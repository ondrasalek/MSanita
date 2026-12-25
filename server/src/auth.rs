use crate::{
    App, AppState, Error, Res,
    audit::{self, About},
};
use argon2::{
    Argon2,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};
use axum::{
    Json,
    extract::{FromRequestParts, State},
    http::{HeaderMap, StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{net::IpAddr, time::{Duration, Instant}};
use uuid::Uuid;

/// Řidič a dispečink mají oddělené cookie (podle cesty), aby obě aplikace šly otevřít v jednom prohlížeči.
#[derive(Clone, Copy)]
pub struct Role(pub &'static str);
pub const DRIVER: Role = Role("ridic");
pub const DISPATCH: Role = Role("dispecink");
pub const OPERATOR: Role = Role("spravce");

#[derive(sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub name: String,
    #[sqlx(skip)]
    pub ip: String,
}
pub struct Driver(pub User);
pub struct Dispatcher(pub User);
pub struct Operator(pub User);

#[derive(sqlx::FromRow)]
struct Session {
    #[sqlx(flatten)]
    user: User,
    stage: String,
    revoked: bool,
    stale: bool,
}

/// Přihlášení v dané fázi. Nedokončené (`totp`, `enroll`) neotevře nic jiného než vlastní dokončení.
pub async fn session(headers: &HeaderMap, app: &App, role: Role, stages: &[&str]) -> Result<(User, String), Error> {
    let hash = Sha256::digest(cookie(headers).ok_or(Error::Unauthorized)?).to_vec();
    let found: Session = sqlx::query_as(
        "select u.id, u.name, s.stage, s.revoked_at is not null or not u.active as revoked, s.last_seen_at < now() - interval '1 minute' as stale
        from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now() and u.role = $2",
    )
    .bind(&hash)
    .bind(role.0)
    .fetch_optional(&app.db)
    .await?
    .ok_or(Error::Unauthorized)?;
    if found.revoked || !app.enabled() {
        return Err(Error::Revoked);
    }
    if !stages.contains(&found.stage.as_str()) {
        return Err(Error::Unauthorized);
    }
    if found.stale {
        sqlx::query("update sessions set last_seen_at = now() where token_hash = $1").bind(&hash).execute(&app.db).await?;
    }
    Ok((User { ip: ip(headers, app), ..found.user }, found.stage))
}

pub fn cookie(headers: &HeaderMap) -> Option<&str> {
    headers.get_all(header::COOKIE).iter().filter_map(|h| h.to_str().ok()).flat_map(|h| h.split("; ")).find_map(|c| c.strip_prefix("sid="))
}

/// Adresu klienta doplňuje proxy jako poslední položku, předchozí si mohl klient vymyslet.
/// Hlavičce od Cloudflare se věří, jen když požadavek opravdu přišel z její sítě.
pub fn ip(headers: &HeaderMap, app: &App) -> String {
    if app.trust_proxy { client_ip(headers).map_or_else(String::new, |ip| ip.to_string()) } else { String::new() }
}

fn client_ip(headers: &HeaderMap) -> Option<IpAddr> {
    let proxy: IpAddr = headers.get_all("x-forwarded-for").iter().next_back()?.to_str().ok()?.rsplit(',').next()?.trim().parse().ok()?;
    let client = headers.get("cf-connecting-ip").and_then(|v| v.to_str().ok()?.parse().ok());
    client.filter(|_| is_cloudflare(proxy)).or(Some(proxy))
}

/// https://www.cloudflare.com/ips/ (seznam z 25. 12. 2026)
fn is_cloudflare(ip: IpAddr) -> bool {
    const V4: [([u8; 4], u32); 15] = [
        ([173, 245, 48, 0], 20), ([103, 21, 244, 0], 22), ([103, 22, 200, 0], 22), ([103, 31, 4, 0], 22), ([141, 101, 64, 0], 18),
        ([108, 162, 192, 0], 18), ([190, 93, 240, 0], 20), ([188, 114, 96, 0], 20), ([197, 234, 240, 0], 22), ([198, 41, 128, 0], 17),
        ([162, 158, 0, 0], 15), ([104, 16, 0, 0], 13), ([104, 24, 0, 0], 14), ([172, 64, 0, 0], 13), ([131, 0, 72, 0], 22),
    ];
    const V6: [(u32, u32); 7] = [
        (0x2400_cb00, 32), (0x2606_4700, 32), (0x2803_f800, 32), (0x2405_b500, 32), (0x2405_8100, 32), (0x2a06_98c0, 29), (0x2c0f_f248, 32),
    ];
    match ip.to_canonical() {
        IpAddr::V4(ip) => V4.iter().any(|(net, bits)| (ip.to_bits() ^ u32::from_be_bytes(*net)) >> (32 - bits) == 0),
        IpAddr::V6(ip) => V6.iter().any(|(net, bits)| ((ip.to_bits() >> 96) as u32 ^ net) >> (32 - bits) == 0),
    }
}

impl FromRequestParts<AppState> for Driver {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &AppState) -> Result<Self, Error> {
        session(&parts.headers, app, DRIVER, &["full"]).await.map(|(user, _)| Driver(user))
    }
}

impl FromRequestParts<AppState> for Dispatcher {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &AppState) -> Result<Self, Error> {
        session(&parts.headers, app, DISPATCH, &["full"]).await.map(|(user, _)| Dispatcher(user))
    }
}

impl FromRequestParts<AppState> for Operator {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &AppState) -> Result<Self, Error> {
        session(&parts.headers, app, OPERATOR, &["full"]).await.map(|(user, _)| Operator(user))
    }
}

/// Řidič musí vydržet i delší dobu bez signálu, dispečink je stále online a vidí údaje všech pacientů.
fn session_minutes(role: Role, stage: &str) -> i32 {
    match (stage, role.0) {
        ("full", "dispecink") => 12 * 60,
        ("full", "spravce") => 60,
        ("full", _) => 30 * 24 * 60,
        _ => 15,
    }
}

pub const MIN_PASSWORD: usize = 12;
/// Ověření hesla schválně stojí procesor a paměť, bez stropu by šlo server zahltit přihlašováním.
static HASHING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
const LOCKOUT: Duration = Duration::from_secs(900);

/// Započítá pokus a po vyčerpání odmítne další. Úspěch počítadlo nuluje přes `succeeded`.
pub fn attempt(app: &App, key: String, max: u32) -> Result<(), Error> {
    // shortcut: počítadlo pokusů je v paměti jednoho procesu, při více instancích přesunout do databáze.
    let mut failures = app.login_failures.lock().unwrap();
    failures.retain(|_, (_, since)| since.elapsed() < LOCKOUT);
    let entry = failures.entry(key).or_insert((0, Instant::now()));
    if entry.0 >= max {
        return Err(Error::Status(StatusCode::TOO_MANY_REQUESTS, "Příliš mnoho pokusů, zkuste to za 15 minut."));
    }
    entry.0 += 1;
    Ok(())
}

pub fn succeeded(app: &App, key: &str) {
    app.login_failures.lock().unwrap().remove(key);
}

pub async fn verify_password(password: String, hash: String) -> bool {
    let _permit = HASHING.acquire().await;
    tokio::task::spawn_blocking(move || PasswordHash::new(&hash).is_ok_and(|h| Argon2::default().verify_password(password.as_bytes(), &h).is_ok()))
        .await
        .unwrap_or(false)
}

#[derive(Deserialize)]
pub struct Login {
    login: String,
    password: String,
}

#[derive(sqlx::FromRow)]
struct Account {
    id: Uuid,
    name: String,
    role: String,
    password_hash: String,
    totp: bool,
    passkey: bool,
}

pub const DISABLED: Error = Error::Status(StatusCode::FORBIDDEN, "Firma má přístup vypnutý. Obraťte se na provozovatele.");

pub async fn login(role: Role, State(app): State<AppState>, headers: HeaderMap, Json(body): Json<Login>) -> Res<Response> {
    const WRONG: Error = Error::Status(StatusCode::UNAUTHORIZED, "Nesprávné jméno nebo heslo.");
    if body.login.len() > 100 || body.password.len() > 1000 {
        return Err(WRONG);
    }
    let ip = ip(&headers, &app);
    if !ip.is_empty() {
        attempt(&app, format!("ip:{ip}"), 50)?;
    }
    // Přípona firmy už rozhodla, do které databáze požadavek přišel.
    let login = body.login.strip_suffix(&app.full_login("")).unwrap_or(&body.login);
    let key = format!("login:{}:{login}", app.code);
    attempt(&app, key.clone(), 10)?;
    let account: Option<Account> = sqlx::query_as(
        "select id, name, role, password_hash, totp_secret is not null as totp, exists(select 1 from passkeys where user_id = users.id) as passkey
        from users where login = $1 and active",
    )
    .bind(login)
    .fetch_optional(&app.db)
    .await?;
    // I pro neznámý login se počítá hash, aby se podle doby odpovědi nedalo zjistit, které účty existují.
    let hash = account.as_ref().map_or_else(|| app.dummy_hash.clone(), |a| a.password_hash.clone());
    let valid = verify_password(body.password, hash).await;
    let id = account.as_ref().map(|a| a.id);
    let Some(account) = account.filter(|_| valid) else {
        audit::insert(&app.db, id, &ip, "Neúspěšné přihlášení", About::default(), false).await?;
        return Err(WRONG);
    };
    succeeded(&app, &key);
    if account.role != role.0 {
        return Err(Error::Status(StatusCode::FORBIDDEN, "Tento účet patří do druhé aplikace."));
    }
    if !app.enabled() {
        return Err(DISABLED);
    }
    let user = User { id: account.id, name: account.name, ip };
    match (account.totp, account.passkey) {
        (true, _) => start_session(&app, role, &user, "totp", "heslo").await,
        (false, true) => Err(Error::Status(StatusCode::FORBIDDEN, "Tento účet se přihlašuje přístupovým klíčem. Když ho nemáte, požádejte dispečink o zrušení druhého ověření.")),
        _ if app.require_2fa || role.0 == OPERATOR.0 => start_session(&app, role, &user, "enroll", "heslo").await,
        _ => start_session(&app, role, &user, "full", "heslo").await,
    }
}

/// Každá fáze dostane nový token, rozpracovaný se nikdy nepovýší na plný.
pub async fn start_session(app: &App, role: Role, user: &User, stage: &str, how: &str) -> Res<Response> {
    let prefix = if app.code.is_empty() { String::new() } else { format!("{}.", app.code) };
    let token = format!("{prefix}{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let minutes = session_minutes(role, stage);
    sqlx::query(
        "with old as (delete from sessions where expires_at < now() or (user_id = $2 and stage <> 'full'))
        insert into sessions (token_hash, user_id, expires_at, stage) values ($1, $2, now() + make_interval(mins => $3), $4)",
    )
    .bind(Sha256::digest(&token).to_vec())
    .bind(user.id)
    .bind(minutes)
    .bind(stage)
    .execute(&app.db)
    .await?;
    let cookie = [(header::SET_COOKIE, set_cookie(app, role, &token, minutes * 60))];
    if stage != "full" {
        return Ok((cookie, Json(json!({ "next": stage }))).into_response());
    }
    audit::write(&app.db, user, "Přihlášení", About { detail: how, ..About::default() }).await?;
    Ok((cookie, Json(json!({ "id": user.id, "name": user.name }))).into_response())
}

pub async fn logout(role: Role, State(app): State<AppState>, headers: HeaderMap) -> Res<Response> {
    if let Some(token) = cookie(&headers) {
        sqlx::query("delete from sessions where token_hash = $1").bind(Sha256::digest(token).to_vec()).execute(&app.db).await?;
    }
    Ok(([(header::SET_COOKIE, set_cookie(&app, role, "", 0))], StatusCode::NO_CONTENT).into_response())
}

/// Odhlásí všechna zařízení účtu. Zařízení řidiče při nejbližším spojení smaže údaje o pacientech.
pub async fn revoke_all(db: &mut sqlx::PgConnection, user: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("update sessions set revoked_at = now() where user_id = $1 and revoked_at is null").bind(user).execute(&mut *db).await?;
    sqlx::query("delete from push_subscriptions where user_id = $1").bind(user).execute(db).await?;
    Ok(())
}

fn set_cookie(app: &App, role: Role, token: &str, max_age: i32) -> String {
    let secure = if app.cookie_secure { "; Secure" } else { "" };
    format!("sid={token}; HttpOnly; SameSite=Strict; Path=/api/{}; Max-Age={max_age}{secure}", role.0)
}

pub fn hash(password: &str) -> String {
    Argon2::default().hash_password(password.as_bytes()).expect("argon2").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_address_cannot_be_forged() {
        let ip = |forwarded: &'static str, cloudflare: &'static str| {
            let headers = HeaderMap::from_iter([
                (header::HeaderName::from_static("x-forwarded-for"), header::HeaderValue::from_static(forwarded)),
                (header::HeaderName::from_static("cf-connecting-ip"), header::HeaderValue::from_static(cloudflare)),
            ]);
            client_ip(&headers).unwrap().to_string()
        };
        assert_eq!(ip("6.6.6.6, 203.0.113.7", "6.6.6.6"), "203.0.113.7"); // přímo na server
        assert_eq!(ip("172.71.1.2", "203.0.113.7"), "203.0.113.7");
        assert_eq!(ip("2606:4700:10::1", "2001:db8::1"), "2001:db8::1");
        assert_eq!(ip("172.72.0.1", "6.6.6.6"), "172.72.0.1"); // těsně za rozsahem
    }
}
