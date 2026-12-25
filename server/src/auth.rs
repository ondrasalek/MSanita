use crate::{App, AppState, Error, Res};
use argon2::{
    Argon2,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};
use axum::{
    Json,
    extract::{FromRequestParts, State},
    http::{StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Řidič a dispečink mají oddělené cookie (podle cesty), aby obě aplikace šly otevřít v jednom prohlížeči.
#[derive(Clone, Copy)]
pub struct Role(pub &'static str);
pub const DRIVER: Role = Role("ridic");
pub const DISPATCH: Role = Role("dispecink");

#[derive(sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub name: String,
}
pub struct Driver(pub User);
pub struct Dispatcher(pub User);

async fn session(parts: &Parts, app: &App, role: Role) -> Result<User, Error> {
    let token = cookie(parts).ok_or(Error::Unauthorized)?;
    sqlx::query_as("select u.id, u.name from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now() and u.active and u.role = $2")
        .bind(Sha256::digest(token).to_vec())
        .bind(role.0)
        .fetch_optional(&app.db)
        .await?
        .ok_or(Error::Unauthorized)
}

fn cookie(parts: &Parts) -> Option<&str> {
    parts
        .headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|h| h.split("; "))
        .find_map(|c| c.strip_prefix("sid="))
}

impl FromRequestParts<AppState> for Driver {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &AppState) -> Result<Self, Error> {
        session(parts, app, DRIVER).await.map(Driver)
    }
}

impl FromRequestParts<AppState> for Dispatcher {
    type Rejection = Error;
    async fn from_request_parts(parts: &mut Parts, app: &AppState) -> Result<Self, Error> {
        session(parts, app, DISPATCH).await.map(Dispatcher)
    }
}

#[derive(Deserialize)]
pub struct Login {
    login: String,
    password: String,
}

/// Řidič musí vydržet i delší dobu bez signálu, dispečink je stále online a vidí údaje všech pacientů.
fn session_hours(role: Role) -> i32 {
    if role.0 == DISPATCH.0 { 12 } else { 30 * 24 }
}

pub const MIN_PASSWORD: usize = 12;
/// Ověření hesla schválně stojí procesor a paměť, bez stropu by šlo server zahltit přihlašováním.
static HASHING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
const MAX_FAILURES: u32 = 10;
const LOCKOUT: Duration = Duration::from_secs(300);

pub async fn login(role: Role, State(app): State<AppState>, Json(body): Json<Login>) -> Res<Response> {
    if body.login.len() > 100 || body.password.len() > 1000 {
        return Err(Error::Status(StatusCode::UNAUTHORIZED, "Nesprávné jméno nebo heslo."));
    }
    // shortcut: počítadlo pokusů je v paměti jednoho procesu, při více instancích přesunout do databáze.
    {
        let mut failures = app.login_failures.lock().unwrap();
        failures.retain(|_, (_, since)| since.elapsed() < LOCKOUT);
        let entry = failures.entry(body.login.clone()).or_insert((0, Instant::now()));
        if entry.0 >= MAX_FAILURES {
            return Err(Error::Status(StatusCode::TOO_MANY_REQUESTS, "Příliš mnoho pokusů, zkuste to za 5 minut."));
        }
        entry.0 += 1;
    }
    let row: Option<(Uuid, String, String, String)> =
        sqlx::query_as("select id, name, role, password_hash from users where login = $1 and active")
            .bind(&body.login)
            .fetch_optional(&app.db)
            .await?;
    // I pro neznámý login se počítá hash, aby se podle doby odpovědi nedalo zjistit, které účty existují.
    let hash = row.as_ref().map_or_else(|| app.dummy_hash.clone(), |r| r.3.clone());
    let password = body.password;
    let permit = HASHING.acquire().await;
    let valid = tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash).is_ok_and(|h| Argon2::default().verify_password(password.as_bytes(), &h).is_ok())
    })
    .await
    .unwrap_or(false);
    drop(permit);
    let Some((id, name, user_role, _)) = row.filter(|_| valid) else {
        return Err(Error::Status(StatusCode::UNAUTHORIZED, "Nesprávné jméno nebo heslo."));
    };
    app.login_failures.lock().unwrap().remove(&body.login);
    if user_role != role.0 {
        return Err(Error::Status(StatusCode::FORBIDDEN, "Tento účet patří do druhé aplikace."));
    }

    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    sqlx::query("with old as (delete from sessions where expires_at < now()) insert into sessions values ($1, $2, now() + make_interval(hours => $3))")
        .bind(Sha256::digest(&token).to_vec())
        .bind(id)
        .bind(session_hours(role))
        .execute(&app.db)
        .await?;
    Ok(([(header::SET_COOKIE, set_cookie(&app, role, &token, session_hours(role) * 3600))], Json(json!({ "id": id, "name": name }))).into_response())
}

pub async fn logout(role: Role, State(app): State<AppState>, parts: Parts) -> Res<Response> {
    if let Some(token) = cookie(&parts) {
        sqlx::query("delete from sessions where token_hash = $1")
            .bind(Sha256::digest(token).to_vec())
            .execute(&app.db)
            .await?;
    }
    Ok(([(header::SET_COOKIE, set_cookie(&app, role, "", 0))], StatusCode::NO_CONTENT).into_response())
}

fn set_cookie(app: &App, role: Role, token: &str, max_age: i32) -> String {
    let secure = if app.cookie_secure { "; Secure" } else { "" };
    format!("sid={token}; HttpOnly; SameSite=Strict; Path=/api/{}; Max-Age={max_age}{secure}", role.0)
}

pub fn hash(password: &str) -> String {
    Argon2::default().hash_password(password.as_bytes()).expect("argon2").to_string()
}
