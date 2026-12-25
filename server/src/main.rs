mod archive;
mod audit;
mod auth;
mod dispatch;
mod driver;
mod notify;
mod retention;
mod second;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderValue, Request, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Redirect, Response},
    routing::{delete, get, post, put},
};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use notify::To;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{
    collections::HashMap,
    env, fmt,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Instant,
};
use tokio::sync::broadcast;
use tower_http::{compression::CompressionLayer, services::ServeDir};

pub struct App {
    db: PgPool,
    changes: broadcast::Sender<(To, &'static str)>,
    login_failures: Mutex<HashMap<String, (u32, Instant)>>,
    dummy_hash: String,
    cookie_secure: bool,
    /// Server je za proxy, která doplňuje X-Forwarded-For.
    trust_proxy: bool,
    require_2fa: bool,
    webauthn: webauthn_rs::Webauthn,
    ceremonies: Mutex<second::Ceremonies>,
    vapid_private: String,
    vapid_public: String,
    vapid_subject: String,
    map_dir: PathBuf,
}
pub type AppState = Arc<App>;
pub type Res<T> = Result<T, Error>;

impl App {
    fn changed(&self, to: To, what: &'static str) {
        let _ = self.changes.send((to, what)); // chyba = nikdo neposlouchá
    }

    /// Nejnovější mapový podklad podle názvu souboru (RRRRMMDD.pmtiles).
    fn map_manifest(&self) -> Value {
        let latest = std::fs::read_dir(&self.map_dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|f| Some((f.file_name().to_str()?.strip_suffix(".pmtiles")?.to_owned(), f.metadata().ok()?.len())))
            .max();
        latest.map_or(Value::Null, |(version, size)| json!({ "version": version, "size": size, "url": format!("/map/{version}.pmtiles") }))
    }
}

#[derive(Debug)]
pub enum Error {
    Unauthorized,
    /// Zařízení odhlásil dispečink, na rozdíl od vypršení má smazat údaje o pacientech.
    Revoked,
    Status(StatusCode, &'static str),
    /// Databáze odmítla obsah dat (formát, omezení), chyba je na straně klienta.
    Data(sqlx::Error),
    Db(sqlx::Error),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        let code = e.as_database_error().and_then(|d| d.code()).unwrap_or_default();
        if code.starts_with("22") || code.starts_with("23") { Error::Data(e) } else { Error::Db(e) }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(match self {
            Error::Unauthorized => "Přihlaste se.",
            Error::Revoked => "Dispečink toto zařízení odhlásil.",
            Error::Status(_, message) => message,
            Error::Data(e) if e.as_database_error().is_some_and(|d| d.is_unique_violation()) => "Záznam se stejným názvem už existuje.",
            Error::Data(_) => "Neplatná nebo neúplná data.",
            Error::Db(_) => "Chyba serveru, zkuste to znovu.",
        })
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let status = match &self {
            Error::Unauthorized | Error::Revoked => StatusCode::UNAUTHORIZED,
            Error::Status(status, _) => *status,
            Error::Data(_) => StatusCode::BAD_REQUEST,
            Error::Db(e) => {
                tracing::error!("databáze: {e}");
                StatusCode::INTERNAL_SERVER_ERROR
            }
        };
        (status, Json(json!({ "error": self.to_string(), "revoked": matches!(self, Error::Revoked) }))).into_response()
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt::init();
    let var = |key: &str, default: &str| env::var(key).unwrap_or_else(|_| default.into());

    let db = PgPool::connect(&env::var("DATABASE_URL").map_err(|_| "Chybí DATABASE_URL, viz .env.example")?).await?;
    sqlx::migrate!().run(&db).await?;
    first_run(&db).await?;

    let (vapid_private,): (String,) = {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key)?;
        sqlx::query_as("with n as (insert into settings values ('vapid', $1) on conflict do nothing returning value) select value from n union all select value from settings where key = 'vapid'")
            .bind(BASE64_URL_SAFE_NO_PAD.encode(key))
            .fetch_one(&db)
            .await?
    };
    let vapid_public = BASE64_URL_SAFE_NO_PAD.encode(web_push::VapidSignatureBuilder::from_base64_no_sub(&vapid_private)?.get_public_key());
    // Přístupové klíče jsou vázané na doménu, po její změně přestanou platit.
    let origin = webauthn_rs::prelude::Url::parse(&var("PUBLIC_URL", "http://localhost:8787"))?;
    let webauthn = webauthn_rs::WebauthnBuilder::new(origin.host_str().ok_or("PUBLIC_URL nemá doménu")?, &origin)?.rp_name("MSANITA").build()?;
    let map_dir = PathBuf::from(var("MAP_DIR", "../data/map"));
    let web = PathBuf::from(var("WEB_DIR", "../web/dist"));
    let app: AppState = Arc::new(App {
        db,
        changes: broadcast::channel(256).0,
        login_failures: Mutex::default(),
        dummy_hash: auth::hash("dummy"),
        cookie_secure: var("COOKIE_SECURE", "1") != "0",
        trust_proxy: var("TRUST_PROXY", "0") == "1",
        require_2fa: var("REQUIRE_2FA", "1") != "0",
        webauthn,
        ceremonies: Mutex::default(),
        vapid_private,
        vapid_public,
        vapid_subject: var("VAPID_SUBJECT", "mailto:admin@example.com"),
        map_dir: map_dir.clone(),
    });

    retention::start(app.db.clone())?;

    let ridic = Router::new()
        .merge(account(auth::DRIVER))
        .route("/snapshot", get(driver::snapshot))
        .route("/sync", post(driver::sync))
        .route("/notifications/read", post(driver::read_notifications))
        .route("/push", post(notify::subscribe))
        .route("/stream", get(async |_: auth::Driver, State(app): State<AppState>| notify::stream(&app, To::Drivers)));
    let dispecink = Router::new()
        .merge(account(auth::DISPATCH))
        .route("/overview", get(dispatch::overview))
        .route("/day", get(dispatch::day))
        .route("/transports", post(dispatch::create_transports))
        .route("/transports/{id}/{version}", put(dispatch::update_transport).delete(dispatch::cancel_transport))
        .route("/shifts/{id}/close", post(dispatch::close_shift))
        .route("/messages", post(dispatch::message))
        .route("/notifications/read", post(dispatch::read_notifications))
        .route("/vehicles", post(dispatch::save_vehicle))
        .route("/places", post(dispatch::save_place))
        .route("/places/{id}", delete(dispatch::delete_place))
        .route("/users", post(dispatch::save_user))
        .route("/users/{id}/logout", post(dispatch::logout_user))
        .route("/users/{id}/reset", post(dispatch::reset_second))
        .route("/audit", get(audit::list))
        .route("/archive", get(archive::list))
        .route("/archive.csv", get(archive::export))
        .route("/patients", get(archive::patients))
        .route("/stream", get(async |_: auth::Dispatcher, State(app): State<AppState>| notify::stream(&app, To::Dispatch)));

    let router = Router::new()
        .nest("/api/ridic", ridic)
        .nest("/api/dispecink", dispecink)
        .route("/", get(async || Redirect::temporary("/dispecink/")))
        .nest_service("/ridic", ServeDir::new(web.join("ridic")))
        .nest_service("/dispecink", ServeDir::new(web.join("dispecink")))
        .layer(CompressionLayer::new())
        // Mapa se čte po částech (Range), komprese by rozbila rozsahy.
        .nest_service("/map", ServeDir::new(map_dir))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .layer(middleware::from_fn(headers))
        .with_state(app);

    let addr = var("BIND", "127.0.0.1:8787");
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    println!("MSANITA běží: http://{addr}/ridic/ a http://{addr}/dispecink/");
    axum::serve(listener, router).await?;
    Ok(())
}

/// Přihlášení a druhé ověření, stejné pro obě aplikace.
fn account(role: auth::Role) -> Router<AppState> {
    Router::new()
        .route("/login", post(move |s, h, b| auth::login(role, s, h, b)))
        .route("/login/totp", post(move |s, h, b| second::login_totp(role, s, h, b)))
        .route("/login/passkey/start", post(second::passkey_start))
        .route("/login/passkey", post(move |s, h, b| second::passkey_finish(role, s, h, b)))
        .route("/logout", post(move |s, h| auth::logout(role, s, h)))
        .route("/security", get(move |s, h| second::overview(role, s, h)))
        .route("/security/totp/start", post(move |s, h, b| second::totp_start(role, s, h, b)))
        .route("/security/totp", post(move |s, h, b| second::totp_finish(role, s, h, b)))
        .route("/security/passkey/start", post(move |s, h, b| second::register_start(role, s, h, b)))
        .route("/security/passkey", post(move |s, h, b| second::register_finish(role, s, h, b)))
        .route("/security/remove", post(move |s, h, b| second::remove(role, s, h, b)))
}

async fn first_run(db: &PgPool) -> Result<(), Box<dyn std::error::Error>> {
    if sqlx::query_scalar("select exists(select 1 from users)").fetch_one(db).await? {
        return Ok(());
    }
    let add = async |login: &str, name: &str, role: &str, password: &str| {
        sqlx::query("insert into users (login, name, role, password_hash) values ($1, $2, $3, $4)")
            .bind(login)
            .bind(name)
            .bind(role)
            .bind(auth::hash(password))
            .execute(db)
            .await
    };
    let password = env::var("ADMIN_PASSWORD").unwrap_or_default();
    if password.is_empty() && env::var("DEMO_DATA").is_ok_and(|v| v == "1") {
        add("dispecer", "Dispečer", "dispecink", "demo1234").await?;
        add("jan", "Jan Novotný", "ridic", "demo1234").await?;
        add("petr", "Petr Svoboda", "ridic", "demo1234").await?;
        sqlx::raw_sql(include_str!("demo.sql")).execute(db).await?;
    } else {
        if password.chars().count() < auth::MIN_PASSWORD {
            return Err("Prázdná databáze: nastavte ADMIN_PASSWORD (účet admin, alespoň 12 znaků), nebo DEMO_DATA=1.".into());
        }
        add("admin", "Správce", "dispecink", &password).await?;
    }
    Ok(())
}

async fn headers(request: Request<axum::body::Body>, next: Next) -> Response {
    let hashed_asset = request.uri().path().contains("/assets/");
    let api = request.uri().path().starts_with("/api/");
    let mut response = next.run(request).await;
    let cache = match (api, hashed_asset && response.status().is_success()) {
        (true, _) => "no-store",
        (_, true) => "public, max-age=31536000, immutable",
        _ => "no-cache",
    };
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::STRICT_TRANSPORT_SECURITY, HeaderValue::from_static("max-age=31536000")); // na http ho prohlížeč ignoruje
    headers.insert("x-robots-tag", HeaderValue::from_static("noindex"));
    headers.insert("permissions-policy", HeaderValue::from_static("geolocation=(self), camera=(), microphone=()"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ),
    );
    response
}
