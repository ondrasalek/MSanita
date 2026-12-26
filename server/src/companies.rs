//! Víc firem v jedné aplikaci. Každá má vlastní schéma v databázi a vlastní připojení, které jiné schéma nevidí.
//! Dotazy proto firmu neřeší: dotaz bez podmínky vrátí nanejvýš data vlastní firmy.
use crate::{
    App, AppState, Error, Res, api,
    auth::{self, Operator, User},
    audit::{self, About},
    notify::To,
};
use axum::{
    Extension, Json, Router,
    body::{Body, to_bytes},
    extract::{Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use std::{
    collections::BTreeMap,
    sync::{Arc, RwLock},
    time::Duration,
};
use tower::ServiceExt;
use uuid::Uuid;

/// Schéma se správou: účty provozovatele a seznam firem.
const OPERATOR_SCHEMA: &str = "sprava";
const UNAVAILABLE: Error = Error::Status(StatusCode::NOT_FOUND, "Firma neexistuje.");

struct Company {
    app: AppState,
    router: Router,
}

pub struct Companies {
    /// Vzor nastavení společného všem firmám.
    base: App,
    options: PgConnectOptions,
    operator: Company,
    /// Klíč je kód firmy. Prázdný má původní firma, její účty se přihlašují bez přípony.
    list: RwLock<BTreeMap<String, Arc<Company>>>,
    creating: tokio::sync::Mutex<()>,
}

/// shortcut: každá firma drží až 5 spojení, Postgres jich má ve výchozím stavu 100. Od zhruba 15 vytížených firem zvýšit max_connections.
fn pool(options: &PgConnectOptions, schema: &str) -> PgPool {
    PgPoolOptions::new()
        .max_connections(5)
        .idle_timeout(Duration::from_secs(60))
        .connect_lazy_with(options.clone().options([("search_path", schema)]))
}

/// Kód prošel `valid_code`, do SQL se tedy nedostane nic než písmena a číslice.
fn schema(code: &str) -> String {
    if code.is_empty() { "public".into() } else { format!("firma_{code}") }
}

fn valid_code(code: &str) -> bool {
    (2..=20).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

async fn migrated(options: &PgConnectOptions, schema: &str) -> Result<PgPool, Box<dyn std::error::Error + Send + Sync>> {
    let db = pool(options, schema);
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("create schema if not exists {schema}"))).execute(&db).await?;
    sqlx::migrate!().run(&db).await?;
    Ok(db)
}

impl Companies {
    pub async fn open(options: PgConnectOptions, base: App) -> Result<Arc<Self>, Box<dyn std::error::Error + Send + Sync>> {
        let db = migrated(&options, OPERATOR_SCHEMA).await?;
        sqlx::raw_sql(
            "create table if not exists companies (code text primary key, name text not null check (name <> ''),
              active boolean not null default true, created_at timestamptz not null default now());
            insert into companies (code, name) values ('', 'Hlavní firma') on conflict do nothing",
        )
        .execute(&db)
        .await?;
        let app = Arc::new(App { db, ..base.fresh() });
        let rows: Vec<(String, String, bool)> = sqlx::query_as("select code, name, active from companies order by code").fetch_all(&app.db).await?;
        let operator = Company { router: api::operator(app.clone()), app };
        let this = Self { base, options, operator, list: RwLock::default(), creating: tokio::sync::Mutex::default() };
        for (code, name, active) in rows {
            this.start(&code, &name, active).await?;
        }
        Ok(Arc::new(this))
    }

    pub fn operator_db(&self) -> &PgPool {
        &self.operator.app.db
    }

    pub fn main_db(&self) -> PgPool {
        self.get("").expect("původní firma existuje vždy").app.db.clone()
    }

    /// Připraví schéma a začne pro firmu obsluhovat požadavky.
    async fn start(&self, code: &str, name: &str, active: bool) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let db = migrated(&self.options, &schema(code)).await?;
        let app = Arc::new(App { db, code: code.into(), company: RwLock::new((name.into(), active)), ..self.base.fresh() });
        crate::retention::start(app.db.clone())?;
        self.list.write().unwrap().insert(code.into(), Arc::new(Company { router: api::company(app.clone()), app }));
        Ok(())
    }

    fn get(&self, code: &str) -> Option<Arc<Company>> {
        self.list.read().unwrap().get(code).cloned()
    }

    /// Přístupový klíč se vybírá beze jména, firmu prozradí až ID uživatele v podpisu.
    async fn by_passkey(&self, body: &[u8]) -> Option<Arc<Company>> {
        let body: Value = serde_json::from_slice(body).ok()?;
        let handle = BASE64_URL_SAFE_NO_PAD.decode(body["credential"]["response"]["userHandle"].as_str()?.trim_end_matches('=')).ok()?;
        let user = Uuid::from_slice(&handle).ok()?;
        let all: Vec<_> = self.list.read().unwrap().values().cloned().collect();
        for company in all {
            if sqlx::query_scalar("select exists(select 1 from users where id = $1)").bind(user).fetch_one(&company.app.db).await.ok()? {
                return Some(company);
            }
        }
        None
    }
}

/// Předá požadavek firmě. Podvržený kód nepomůže: token platí jen ve schématu, kde vznikl.
pub async fn dispatch(State(all): State<Arc<Companies>>, request: Request) -> Response {
    let path = request.uri().path().to_owned();
    if !path.starts_with("/api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    if path.starts_with("/api/spravce/") {
        let router = all.operator.router.clone().layer(Extension(all.clone()));
        return router.oneshot(request).await.into_response();
    }
    let (request, company) = if path.ends_with("/login/passkey") {
        let (parts, body) = request.into_parts();
        let Ok(bytes) = to_bytes(body, 64 * 1024).await else { return StatusCode::PAYLOAD_TOO_LARGE.into_response() };
        let company = all.by_passkey(&bytes).await;
        (Request::from_parts(parts, Body::from(bytes)), company)
    } else if path.ends_with("/login") {
        let code = request.uri().query().and_then(|q| q.strip_prefix("firma=")).unwrap_or_default().to_owned();
        // Neznámá firma se chová jako neznámý účet.
        (request, all.get(&code))
    } else {
        let code = auth::cookie(request.headers()).and_then(|c| c.split_once('.')).map_or("", |(code, _)| code).to_owned();
        (request, all.get(&code))
    };
    let Some(company) = company.or_else(|| all.get("")) else { return UNAVAILABLE.into_response() };
    company.router.clone().oneshot(request).await.into_response()
}

// ---------- Správcovský panel ----------

/// Jen provozní údaje. Jména ani převozy pacientů odtud získat nejde.
pub async fn list(Operator(me): Operator, State(app): State<AppState>, Extension(all): Extension<Arc<Companies>>) -> Res<Json<Value>> {
    let rows: Vec<(String, String, bool, String)> =
        sqlx::query_as("select code, name, active, created_at::date::text from companies order by code").fetch_all(&app.db).await?;
    let mut out = vec![];
    for (code, name, active, created) in rows {
        let company = all.get(&code).ok_or(UNAVAILABLE)?;
        let (mut data,): (Value,) = sqlx::query_as(
            "select json_build_object(
              'drivers', (select count(*) from users where role = 'ridic' and active),
              'transports', (select count(*) from transports where day > current_date - 30),
              'last_seen_at', (select max(last_seen_at) from sessions where stage = 'full'),
              'dispatchers', (select coalesce(json_agg(u order by u.name), '[]') from (
                select id, login, name, active, totp_secret is not null or exists(select 1 from passkeys where user_id = users.id) as second
                from users where role = 'dispecink') u))",
        )
        .fetch_one(&company.app.db)
        .await?;
        for (key, value) in [("code", json!(code)), ("name", json!(name)), ("active", json!(active)), ("created", json!(created))] {
            data[key] = value;
        }
        out.push(data);
    }
    Ok(Json(json!({ "me": { "id": me.id, "name": me.name }, "companies": out })))
}

fn strong(password: &str) -> Result<(), Error> {
    if password.chars().count() < auth::MIN_PASSWORD {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Heslo musí mít alespoň 12 znaků."));
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct NewCompany {
    code: String,
    name: String,
    login: String,
    user_name: String,
    password: String,
}

pub async fn create(Operator(me): Operator, State(app): State<AppState>, Extension(all): Extension<Arc<Companies>>, Json(c): Json<NewCompany>) -> Res<StatusCode> {
    let _one = all.creating.lock().await;
    if !valid_code(&c.code) {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Kód firmy má 2 až 20 malých písmen bez diakritiky nebo číslic."));
    }
    if c.name.trim().is_empty() || c.user_name.trim().is_empty() || c.login.trim().is_empty() || c.login.contains('@') {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Vyplňte název firmy, jméno dispečera a přihlašovací jméno bez zavináče."));
    }
    strong(&c.password)?;
    if all.get(&c.code).is_some() {
        return Err(Error::Status(StatusCode::CONFLICT, "Firma s tímto kódem už existuje."));
    }
    let failed = |e: Box<dyn std::error::Error + Send + Sync>| {
        tracing::error!("založení firmy: {e}");
        Error::Status(StatusCode::INTERNAL_SERVER_ERROR, "Firmu se nepodařilo založit, zkuste to znovu.")
    };
    // Řádek v seznamu až nakonec: nedokončené založení jde zopakovat.
    let db = migrated(&all.options, &schema(&c.code)).await.map_err(failed)?;
    sqlx::query("insert into users (login, name, role, password_hash) values ($1, $2, 'dispecink', $3) on conflict (login) do update set name = $2, password_hash = $3")
        .bind(c.login.trim())
        .bind(c.user_name.trim())
        .bind(auth::hash(&c.password))
        .execute(&db)
        .await?;
    sqlx::query("insert into companies (code, name) values ($1, $2)").bind(&c.code).bind(c.name.trim()).execute(&app.db).await?;
    all.start(&c.code, c.name.trim(), true).await.map_err(failed)?;
    audit::write(&app.db, &me, "Založení firmy", About { detail: &c.name, ..About::default() }).await?;
    Ok(StatusCode::CREATED)
}

#[derive(Deserialize)]
pub struct Change {
    code: String,
    name: String,
    active: bool,
}

/// Vypnutá firma o data nepřijde. Její zařízení se odhlásí a smažou údaje o pacientech.
pub async fn update(Operator(me): Operator, State(app): State<AppState>, Extension(all): Extension<Arc<Companies>>, Json(c): Json<Change>) -> Res<StatusCode> {
    let company = all.get(&c.code).ok_or(UNAVAILABLE)?;
    sqlx::query("update companies set name = $2, active = $3 where code = $1").bind(&c.code).bind(c.name.trim()).bind(c.active).execute(&app.db).await?;
    *company.app.company.write().unwrap() = (c.name.trim().into(), c.active);
    let what = format!("{}: {}", c.name, if c.active { "aktivní" } else { "vypnutá" });
    audit::write(&app.db, &me, "Změna firmy", About { detail: &what, ..About::default() }).await?;
    in_company(&company.app, &me, "Provozovatel: změna firmy", &what).await?;
    company.app.changed(To::Dispatch, "all");
    company.app.changed(To::Drivers, "all");
    Ok(StatusCode::NO_CONTENT)
}

/// Zásah provozovatele musí firma vidět ve svém protokolu.
async fn in_company(app: &App, me: &User, action: &str, detail: &str) -> Result<(), sqlx::Error> {
    audit::insert(&app.db, None, &me.ip, action, About { detail, ..About::default() }, false).await
}

#[derive(Deserialize)]
pub struct NewDispatcher {
    code: String,
    login: String,
    name: String,
    password: String,
}

/// Další dispečer firmy. Existující účet nepřepíše, na to je `restore`.
pub async fn add_dispatcher(Operator(me): Operator, State(app): State<AppState>, Extension(all): Extension<Arc<Companies>>, Json(d): Json<NewDispatcher>) -> Res<StatusCode> {
    let (login, name) = (d.login.trim(), d.name.trim());
    if name.is_empty() || login.is_empty() || login.contains('@') {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Vyplňte jméno a přihlašovací jméno bez zavináče."));
    }
    strong(&d.password)?;
    let company = all.get(&d.code).ok_or(UNAVAILABLE)?;
    let added = sqlx::query("insert into users (login, name, role, password_hash) values ($1, $2, 'dispecink', $3) on conflict (login) do nothing")
        .bind(login)
        .bind(name)
        .bind(auth::hash(&d.password))
        .execute(&company.app.db)
        .await?;
    if added.rows_affected() == 0 {
        return Err(Error::Status(StatusCode::CONFLICT, "Toto přihlašovací jméno už ve firmě někdo má."));
    }
    in_company(&company.app, &me, "Provozovatel: nový dispečer", name).await?;
    let company_name = company.app.company.read().unwrap().0.clone();
    audit::write(&app.db, &me, "Nový dispečer", About { detail: &format!("{company_name}: {name}"), ..About::default() }).await?;
    company.app.changed(To::Dispatch, "all");
    Ok(StatusCode::CREATED)
}

#[derive(Deserialize)]
pub struct Access {
    code: String,
    user: Uuid,
    password: String,
}

/// Pro firmu, které se nikdo nedokáže přihlásit: nové heslo a zrušené druhé ověření jednoho dispečera.
pub async fn restore(Operator(me): Operator, State(app): State<AppState>, Extension(all): Extension<Arc<Companies>>, Json(a): Json<Access>) -> Res<StatusCode> {
    strong(&a.password)?;
    let company = all.get(&a.code).ok_or(UNAVAILABLE)?;
    let mut tx = company.app.db.begin().await?;
    let name: Option<String> = sqlx::query_scalar(
        "update users set password_hash = $2, totp_secret = null, totp_pending = null, active = true where id = $1 and role = 'dispecink' returning name",
    )
    .bind(a.user)
    .bind(auth::hash(&a.password))
    .fetch_optional(&mut *tx)
    .await?;
    let name = name.ok_or(Error::Status(StatusCode::NOT_FOUND, "Dispečer neexistuje."))?;
    sqlx::query("delete from passkeys where user_id = $1").bind(a.user).execute(&mut *tx).await?;
    auth::revoke_all(&mut tx, a.user).await?;
    tx.commit().await?;
    in_company(&company.app, &me, "Provozovatel: obnova přístupu", &name).await?;
    let company_name = company.app.company.read().unwrap().0.clone();
    audit::write(&app.db, &me, "Obnova přístupu", About { detail: &format!("{company_name}: {name}"), ..About::default() }).await?;
    company.app.changed(To::Dispatch, "all");
    Ok(StatusCode::NO_CONTENT)
}
