//! Druhé ověření: přístupový klíč (passkey) nebo jednorázový kód z aplikace.
//! Klíč sám ověřuje zařízení i člověka (otisk, obličej, PIN), proto nahrazuje heslo i kód.
use crate::{
    App, AppState, Error, Res,
    audit::{self, About},
    auth::{Role, User, attempt, session, start_session, succeeded, verify_password},
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, time::{Duration, Instant}};
use totp_rs::{Builder, Secret, Totp};
use uuid::Uuid;
use webauthn_rs::prelude::*;

const BAD_KEY: Error = Error::Status(StatusCode::UNAUTHORIZED, "Přístupový klíč se nepodařilo ověřit.");
const BAD_CODE: Error = Error::Status(StatusCode::UNAUTHORIZED, "Nesprávný nebo už použitý kód.");
const EXPIRED: Error = Error::Status(StatusCode::BAD_REQUEST, "Ověření vypršelo, začněte znovu.");

pub enum Ceremony {
    Login(DiscoverableAuthentication),
    Register(Uuid, PasskeyRegistration),
}

/// Rozpracovaná ověření. Výzva platí 5 minut a jde použít jen jednou.
#[derive(Default)]
pub struct Ceremonies(HashMap<Uuid, (Instant, Ceremony)>);

impl Ceremonies {
    fn put(&mut self, ceremony: Ceremony) -> Result<Uuid, Error> {
        self.0.retain(|_, (since, _)| since.elapsed() < Duration::from_secs(300));
        // Začít přihlášení může kdokoli, paměť proto musí mít strop.
        if self.0.len() >= 10_000 {
            return Err(Error::Status(StatusCode::TOO_MANY_REQUESTS, "Server je přetížený, zkuste to za chvíli."));
        }
        let id = Uuid::new_v4();
        self.0.insert(id, (Instant::now(), ceremony));
        Ok(id)
    }
    fn take(&mut self, id: Uuid) -> Result<Ceremony, Error> {
        self.0.remove(&id).filter(|(since, _)| since.elapsed() < Duration::from_secs(300)).map(|(_, c)| c).ok_or(EXPIRED)
    }
}

fn webauthn_error(e: WebauthnError) -> Error {
    tracing::warn!("přístupový klíč: {e}");
    BAD_KEY
}

// ---------- Přihlášení ----------

#[derive(Deserialize)]
pub struct Code {
    code: String,
}

pub async fn login_totp(role: Role, State(app): State<AppState>, headers: HeaderMap, Json(body): Json<Code>) -> Res<Response> {
    let (user, _) = session(&headers, &app, role, &["totp"]).await?;
    let key = format!("totp:{}", user.id);
    // Úspěšné heslo tohle počítadlo nenuluje, jinak by šlo kód hádat donekonečna.
    attempt(&app, key.clone(), 5)?;
    let secret: Option<String> = sqlx::query_scalar("select totp_secret from users where id = $1").bind(user.id).fetch_one(&app.db).await?;
    let step = secret.and_then(|s| totp(&s, "").ok()?.check_current(&body.code)).ok_or(BAD_CODE)?;
    let fresh = sqlx::query("update users set totp_step = $2 where id = $1 and totp_step < $2").bind(user.id).bind(step as i64).execute(&app.db).await?;
    if fresh.rows_affected() == 0 {
        return Err(BAD_CODE);
    }
    succeeded(&app, &key);
    start_session(&app, role, &user, "full", "heslo a kód").await
}

pub async fn passkey_start(State(app): State<AppState>, headers: HeaderMap) -> Res<Json<Value>> {
    let ip = crate::auth::ip(&headers, &app);
    if !ip.is_empty() {
        attempt(&app, format!("passkey:{ip}"), 100)?;
    }
    let (options, state) = app.webauthn.start_discoverable_authentication().map_err(webauthn_error)?;
    let id = app.ceremonies.lock().unwrap().put(Ceremony::Login(state))?;
    Ok(Json(json!({ "id": id, "options": options.public_key })))
}

#[derive(Deserialize)]
pub struct KeyLogin {
    id: Uuid,
    credential: PublicKeyCredential,
}

pub async fn passkey_finish(role: Role, State(app): State<AppState>, headers: HeaderMap, Json(body): Json<KeyLogin>) -> Res<Response> {
    let Ceremony::Login(state) = app.ceremonies.lock().unwrap().take(body.id)? else { return Err(EXPIRED) };
    let (user_id, credential_id) = app.webauthn.identify_discoverable_authentication(&body.credential).map_err(webauthn_error)?;
    let row: Option<(Value, String, String)> = sqlx::query_as(
        "select p.data, u.name, u.role from passkeys p join users u on u.id = p.user_id where p.id = $1 and p.user_id = $2 and u.active",
    )
    .bind(credential_id)
    .bind(user_id)
    .fetch_optional(&app.db)
    .await?;
    let (data, name, user_role) = row.ok_or(Error::Status(StatusCode::UNAUTHORIZED, "Tento přístupový klíč už neplatí."))?;
    let mut passkey: Passkey = serde_json::from_value(data).map_err(|_| BAD_KEY)?;
    let result = app.webauthn.finish_discoverable_authentication_v2(&body.credential, state, &passkey).map_err(webauthn_error)?;
    if !result.user_verified() {
        return Err(BAD_KEY);
    }
    if !app.enabled() {
        return Err(crate::auth::DISABLED);
    }
    if user_role != role.0 {
        return Err(Error::Status(StatusCode::FORBIDDEN, "Tento účet patří do druhé aplikace."));
    }
    passkey.update_credential(&result);
    sqlx::query("update passkeys set data = $2, last_used_at = now() where id = $1").bind(credential_id).bind(json!(passkey)).execute(&app.db).await?;
    let user = User { id: user_id, name, ip: crate::auth::ip(&headers, &app) };
    start_session(&app, role, &user, "full", "přístupový klíč").await
}

// ---------- Nastavení vlastního účtu ----------

pub async fn overview(role: Role, State(app): State<AppState>, headers: HeaderMap) -> Res<Json<Value>> {
    let (user, _) = session(&headers, &app, role, &["full", "enroll"]).await?;
    let (data,): (Value,) = sqlx::query_as(
        "select json_build_object('totp', totp_secret is not null, 'passkeys', (select coalesce(json_agg(p order by p.created_at), '[]') from (
          select encode(id, 'hex') as id, name, created_at, last_used_at from passkeys where user_id = users.id) p)) from users where id = $1",
    )
    .bind(user.id)
    .fetch_one(&app.db)
    .await?;
    Ok(Json(data))
}

#[derive(Deserialize)]
pub struct Confirm {
    #[serde(default)]
    password: String,
}

/// Změnu způsobu přihlášení musí potvrdit heslo, aby ji neudělal nikdo u cizího odemčeného zařízení.
async fn confirmed(app: &App, role: Role, headers: &HeaderMap, password: String) -> Result<User, Error> {
    let (user, stage) = session(headers, app, role, &["full", "enroll"]).await?;
    if stage == "enroll" {
        // Heslo právě zadal. Kdo už druhé ověření má, nesmí ho touto cestou obejít.
        return Ok(user);
    }
    let key = format!("confirm:{}", user.id);
    attempt(app, key.clone(), 10)?;
    let hash: String = sqlx::query_scalar("select password_hash from users where id = $1").bind(user.id).fetch_one(&app.db).await?;
    if password.len() > 1000 || !verify_password(password, hash).await {
        return Err(Error::Status(StatusCode::FORBIDDEN, "Nesprávné heslo."));
    }
    succeeded(app, &key);
    Ok(user)
}

/// Po prvním nastavení se nedokončené přihlášení změní na plné, jinak stačí potvrzení.
async fn enrolled(app: &App, role: Role, headers: &HeaderMap, user: &User, how: &str) -> Res<Response> {
    audit::write(&app.db, user, "Nastavení druhého ověření", About { detail: how, ..About::default() }).await?;
    match session(headers, app, role, &["full", "enroll"]).await?.1.as_str() {
        "enroll" => start_session(app, role, user, "full", "první nastavení").await,
        _ => Ok(StatusCode::NO_CONTENT.into_response()),
    }
}

fn totp(secret: &str, account: &str) -> Result<Totp, Error> {
    const BROKEN: Error = Error::Status(StatusCode::INTERNAL_SERVER_ERROR, "Jednorázový kód nejde ověřit.");
    let secret = Secret::try_from_base32(secret).map_err(|_| BROKEN)?;
    // Dvojtečka v otpauth adrese odděluje vydavatele od účtu.
    Builder::new().with_secret(secret).with_issuer(Some("MSANITA")).with_account_name(account.replace(':', "-")).build().map_err(|_| BROKEN)
}

pub async fn totp_start(role: Role, State(app): State<AppState>, headers: HeaderMap, Json(body): Json<Confirm>) -> Res<Json<Value>> {
    let user = confirmed(&app, role, &headers, body.password).await?;
    let secret = Secret::generate().to_base32();
    let login: String =
        sqlx::query_scalar("update users set totp_pending = $2 where id = $1 returning login").bind(user.id).bind(&secret).fetch_one(&app.db).await?;
    let totp = totp(&secret, &app.full_login(&login))?;
    let failed = |_| Error::Status(StatusCode::INTERNAL_SERVER_ERROR, "Kód QR se nepodařilo vytvořit.");
    Ok(Json(json!({ "secret": secret, "url": totp.to_url().map_err(failed)?, "qr": totp.to_qr_base64().map_err(failed)? })))
}

pub async fn totp_finish(role: Role, State(app): State<AppState>, headers: HeaderMap, Json(body): Json<Code>) -> Res<Response> {
    let (user, _) = session(&headers, &app, role, &["full", "enroll"]).await?;
    attempt(&app, format!("totp:{}", user.id), 5)?;
    let pending: Option<String> = sqlx::query_scalar("select totp_pending from users where id = $1").bind(user.id).fetch_one(&app.db).await?;
    let step = totp(&pending.ok_or(EXPIRED)?, "")?.check_current(&body.code).ok_or(BAD_CODE)?;
    sqlx::query("update users set totp_secret = totp_pending, totp_pending = null, totp_step = $2 where id = $1").bind(user.id).bind(step as i64).execute(&app.db).await?;
    succeeded(&app, &format!("totp:{}", user.id));
    enrolled(&app, role, &headers, &user, "jednorázové kódy").await
}

pub async fn register_start(role: Role, State(app): State<AppState>, headers: HeaderMap, Json(body): Json<Confirm>) -> Res<Json<Value>> {
    let user = confirmed(&app, role, &headers, body.password).await?;
    let login: String = sqlx::query_scalar("select login from users where id = $1").bind(user.id).fetch_one(&app.db).await?;
    let known: Vec<CredentialID> = sqlx::query_scalar("select id from passkeys where user_id = $1").bind(user.id).fetch_all(&app.db).await?;
    let (options, state) = app.webauthn.start_passkey_registration(user.id, &app.full_login(&login), &user.name, Some(known)).map_err(webauthn_error)?;
    let id = app.ceremonies.lock().unwrap().put(Ceremony::Register(user.id, state))?;
    Ok(Json(json!({ "id": id, "options": options.public_key })))
}

#[derive(Deserialize)]
pub struct NewKey {
    id: Uuid,
    name: String,
    credential: RegisterPublicKeyCredential,
}

pub async fn register_finish(role: Role, State(app): State<AppState>, headers: HeaderMap, Json(body): Json<NewKey>) -> Res<Response> {
    let (user, _) = session(&headers, &app, role, &["full", "enroll"]).await?;
    let Ceremony::Register(owner, state) = app.ceremonies.lock().unwrap().take(body.id)? else { return Err(EXPIRED) };
    if owner != user.id {
        return Err(EXPIRED);
    }
    let passkey = app.webauthn.finish_passkey_registration(&body.credential, &state).map_err(webauthn_error)?;
    let id: &[u8] = passkey.cred_id().as_ref();
    let name: String = body.name.chars().take(60).collect();
    sqlx::query("insert into passkeys (id, user_id, name, data) values ($1, $2, $3, $4)").bind(id).bind(user.id).bind(&name).bind(json!(passkey)).execute(&app.db).await?;
    enrolled(&app, role, &headers, &user, &format!("přístupový klíč {name}")).await
}

#[derive(Deserialize)]
pub struct Remove {
    password: String,
    /// Prázdné = jednorázové kódy.
    passkey: Option<String>,
}

pub async fn remove(role: Role, State(app): State<AppState>, headers: HeaderMap, Json(body): Json<Remove>) -> Res<StatusCode> {
    session(&headers, &app, role, &["full"]).await?;
    let user = confirmed(&app, role, &headers, body.password).await?;
    let mut tx = app.db.begin().await?;
    // Zámek řádku: dvě souběžná odebrání nesmí odstranit poslední způsob.
    let count: i64 = {
        let totp: bool = sqlx::query_scalar("select totp_secret is not null from users where id = $1 for update").bind(user.id).fetch_one(&mut *tx).await?;
        let keys: i64 = sqlx::query_scalar("select count(*) from passkeys where user_id = $1").bind(user.id).fetch_one(&mut *tx).await?;
        keys + i64::from(totp)
    };
    if (app.require_2fa || role.0 == crate::auth::OPERATOR.0) && count < 2 {
        return Err(Error::Status(StatusCode::CONFLICT, "Poslední způsob ověření nejde odebrat. Nejdřív přidejte jiný."));
    }
    match &body.passkey {
        Some(id) => sqlx::query("delete from passkeys where user_id = $1 and encode(id, 'hex') = $2").bind(user.id).bind(id).execute(&mut *tx).await?,
        None => sqlx::query("update users set totp_secret = null, totp_pending = null where id = $1").bind(user.id).execute(&mut *tx).await?,
    };
    tx.commit().await?;
    audit::write(&app.db, &user, "Odebrání druhého ověření", About { detail: if body.passkey.is_some() { "přístupový klíč" } else { "jednorázové kódy" }, ..About::default() }).await?;
    Ok(StatusCode::NO_CONTENT)
}
