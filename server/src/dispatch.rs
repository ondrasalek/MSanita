use crate::{App, AppState, Error, Res, audit::{self, About}, auth, auth::Dispatcher, notify, notify::To};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

async fn json_query(app: &App, sql: &'static str, day: Option<&str>) -> Res<Json<Value>> {
    let mut query = sqlx::query_as(sql);
    if let Some(day) = day {
        query = query.bind(day.to_owned());
    }
    let (value,): (Value,) = query.fetch_one(&app.db).await?;
    Ok(Json(value))
}

/// Číselníky, živý stav vozidel a zprávy.
pub async fn overview(Dispatcher(me): Dispatcher, State(app): State<AppState>) -> Res<Json<Value>> {
    let Json(mut data) = json_query(
        &app,
        "select json_build_object(
          'vehicles', (select coalesce(json_agg(v order by v.plate), '[]') from vehicles v),
          'users', (select coalesce(json_agg(u order by u.name), '[]') from (select id, login, name, role, active, totp_secret is not null as totp,
            (select count(*) from passkeys where user_id = users.id) as passkeys,
            (select count(*) from sessions where user_id = users.id and stage = 'full' and revoked_at is null and expires_at > now()) as devices,
            (select max(last_seen_at) from sessions where user_id = users.id and stage = 'full' and revoked_at is null) as last_seen_at from users) u),
          'places', (select coalesce(json_agg(p order by p.name), '[]') from places p),
          'live', (select coalesce(json_agg(l order by l.plate), '[]') from (
            select s.*, p.at as pos_at, p.lat, p.lon, p.speed from shift_full s
            left join lateral (select * from positions where shift_id = s.id order by at desc limit 1) p on true
            where s.ended_at is null) l),
          'notifications', (select coalesce(json_agg(n order by n.created_at desc), '[]') from (
            select id, title, body, created_at, read_at from notifications where user_id is null order by created_at desc limit 50) n))",
        None,
    )
    .await?;
    data["me"] = json!({ "id": me.id, "name": me.name });
    data["map"] = app.map_manifest();
    data["company"] = json!({ "code": app.code, "name": app.company.read().unwrap().0 });
    Ok(Json(data))
}

#[derive(Deserialize)]
pub struct Day {
    day: String,
}

/// Převozy a směny jednoho dne. U směn jsou i převozy, které spadají na jiný den (směna přes půlnoc).
pub async fn day(Dispatcher(me): Dispatcher, State(app): State<AppState>, Query(q): Query<Day>) -> Res<Json<Value>> {
    audit::view(&app.db, &me, audit::VIEW_DAY, About { day: Some(&q.day), ..About::default() }).await?;
    json_query(
        &app,
        "with day_shifts as (select * from shift_full s where (s.started_at at time zone 'Europe/Prague')::date = $1::text::date)
        select json_build_object(
          'shifts', (select coalesce(json_agg(s order by s.started_at), '[]') from day_shifts s),
          'transports', (select coalesce(json_agg(to_jsonb(t) || jsonb_build_object('insured_no', coalesce(p.insured_no, '')) order by t.day, t.pickup, t.trip_id, t.id), '[]')
            from transport_full t left join patients p on p.id = t.patient_id
            where t.day = $1::text::date or t.id in (select e.transport_id from events e join day_shifts s on s.id = e.shift_id)))",
        Some(&q.day),
    )
    .await
}

const DRIVER_OK: &str = "select exists(select 1 from users where id = $1 and role = 'ridic' and active)";

async fn check_driver(app: &App, driver: Option<Uuid>) -> Result<(), Error> {
    if driver.is_none() || sqlx::query_scalar::<_, bool>(DRIVER_OK).bind(driver).fetch_one(&app.db).await? {
        return Ok(());
    }
    Err(Error::Status(StatusCode::BAD_REQUEST, "Vybraný řidič není aktivní."))
}

fn driver_id(body: &Value) -> Result<Option<Uuid>, Error> {
    match body["driver_id"].as_str() {
        None => Ok(None),
        Some(s) => s.parse().map(Some).map_err(|_| Error::Status(StatusCode::BAD_REQUEST, "Neplatný řidič.")),
    }
}

#[derive(sqlx::FromRow)]
struct Brief {
    id: Uuid,
    driver_id: Option<Uuid>,
    day: String,
    label: String,
}

async fn notify_driver(app: &AppState, driver: Option<Uuid>, title: &'static str, t: &Brief) -> Result<(), Error> {
    if let Some(driver) = driver {
        notify::driver(app, driver, title, &t.label, Some(&t.day)).await?;
    }
    Ok(())
}

async fn log(app: &AppState, me: &auth::User, action: &str, t: &Brief) -> Result<(), sqlx::Error> {
    audit::write(&app.db, me, action, About { transport: Some(t.id), day: Some(&t.day), ..About::default() }).await
}

/// Založí kartu pacienta, nebo ji srovná s údaji z převozu.
async fn save_patient(tx: &mut sqlx::PgConnection, body: &Value) -> Result<Uuid, Error> {
    let text = |key: &str| body[key].as_str().unwrap_or_default().trim().to_owned();
    let id: Option<Uuid> = match body["patient_id"].as_str() {
        None => None,
        Some(s) => Some(s.parse().map_err(|_| Error::Status(StatusCode::BAD_REQUEST, "Neplatný pacient."))?),
    };
    let insured_no = text("insured_no").replace([' ', '/'], "");
    let digits = insured_no.bytes().all(|b| b.is_ascii_digit());
    if !digits || !matches!(insured_no.len(), 0 | 9 | 10) {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Číslo pojištěnce má 9 nebo 10 číslic."));
    }
    let taken: bool = sqlx::query_scalar("select exists(select 1 from patients where insured_no = $1 and $1 <> '' and id is distinct from $2)")
        .bind(&insured_no)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if taken {
        return Err(Error::Status(StatusCode::CONFLICT, "Pacient s tímto číslem pojištěnce už v evidenci je. Vyhledejte ho podle čísla."));
    }
    let saved: Option<Uuid> = sqlx::query_scalar(if id.is_some() {
        "update patients set name = $2, insured_no = $3, phone = $4, insurer = $5 where id = $1 returning id"
    } else {
        "insert into patients (id, name, insured_no, phone, insurer) values (coalesce($1, gen_random_uuid()), $2, $3, $4, $5) returning id"
    })
    .bind(id)
    .bind(text("patient"))
    .bind(insured_no)
    .bind(text("phone"))
    .bind(text("insurer"))
    .fetch_optional(tx)
    .await?;
    saved.ok_or(Error::Status(StatusCode::CONFLICT, "Karta pacienta už neexistuje. Založte ho znovu."))
}

/// Jeden převoz pro každého pacienta. Všichni z jednoho požadavku jedou společně, `trip_id` je přidá k existující cestě.
pub async fn create_transports(Dispatcher(me): Dispatcher, State(app): State<AppState>, Json(bodies): Json<Vec<Value>>) -> Res<StatusCode> {
    let Some(first) = bodies.first().filter(|_| bodies.len() <= 10) else {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Cesta musí mít 1 až 10 pacientů."));
    };
    let driver = driver_id(first)?;
    check_driver(&app, driver).await?;
    let mut tx = app.db.begin().await?;
    let trip: Option<i32> = match first["trip_id"].as_i64() {
        None => sqlx::query_scalar("select nextval('trip_numbers')::int").fetch_optional(&mut *tx).await?,
        Some(id) => sqlx::query_scalar("select trip_id from transports where trip_id = $1 limit 1").bind(id as i32).fetch_optional(&mut *tx).await?,
    };
    let trip = trip.ok_or(Error::Status(StatusCode::BAD_REQUEST, "Cesta neexistuje."))?;
    let mut created: Vec<Brief> = vec![];
    for body in &bodies {
        let patient = save_patient(&mut tx, body).await?;
        let t = sqlx::query_as(
            "insert into transports (day, pickup, arrive_by, from_name, from_lat, from_lon, to_name, to_lat, to_lon,
              patient, phone, insurer, mobility, oxygen, escorts, note, driver_id, updated_by, trip_id, patient_id)
            select x.*, y.*, $3, $4, $5, $6 from jsonb_to_record($1) as x(day date, pickup time, arrive_by time,
              from_name text, from_lat float8, from_lon float8, to_name text, to_lat float8, to_lon float8),
              jsonb_to_record($2) as y(patient text, phone text, insurer text, mobility text, oxygen bool, escorts int, note text)
            returning id, driver_id, day::text, to_char(day, 'FMDD. FMMM. ') || to_char(pickup, 'HH24:MI ') || from_name || ' → ' || to_name as label",
        )
        .bind(first)
        .bind(body)
        .bind(driver)
        .bind(me.id)
        .bind(trip)
        .bind(patient)
        .fetch_one(&mut *tx)
        .await?;
        created.push(t);
    }
    tx.commit().await?;
    for t in &created {
        log(&app, &me, "Založení převozu", t).await?;
    }
    notify_driver(&app, driver, "Nový převoz", &created[0]).await?;
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all");
    Ok(StatusCode::CREATED)
}

/// Zamkne převoz a ověří, že ho mezitím nezměnil jiný dispečer. Vrací, jestli už pacienta někdo veze nebo odvezl.
async fn lock(tx: &mut sqlx::PgConnection, id: Uuid, version: i32) -> Result<(Brief, bool), Error> {
    let old: Option<Brief> = sqlx::query_as(
        "select id, driver_id, day::text, to_char(day, 'FMDD. FMMM. ') || to_char(pickup, 'HH24:MI ') || from_name || ' → ' || to_name as label
        from transports where id = $1 and version = $2 and cancelled_at is null for update",
    )
    .bind(id)
    .bind(version)
    .fetch_optional(&mut *tx)
    .await?;
    let old = old.ok_or(Error::Status(StatusCode::CONFLICT, "Převoz mezitím změnil někdo jiný. Načtěte ho znovu."))?;
    let started: bool = sqlx::query_scalar("select status in ('onboard', 'done') from transport_full where id = $1").bind(id).fetch_one(tx).await?;
    Ok((old, started))
}

const STARTED: Error = Error::Status(StatusCode::CONFLICT, "Pacient už je na cestě nebo odvezený, převoz nejde zrušit ani přeřadit.");

pub async fn update_transport(
    Dispatcher(me): Dispatcher,
    State(app): State<AppState>,
    Path((id, version)): Path<(Uuid, i32)>,
    Json(body): Json<Value>,
) -> Res<StatusCode> {
    let driver = driver_id(&body)?;
    let mut tx = app.db.begin().await?;
    let (old, started) = lock(&mut tx, id, version).await?;
    let reassigned = old.driver_id != driver;
    if reassigned {
        if started {
            return Err(STARTED);
        }
        check_driver(&app, driver).await?;
    }
    let patient = save_patient(&mut tx, &body).await?;
    let new: Brief = sqlx::query_as(
        "update transports t set day = x.day, pickup = x.pickup, arrive_by = x.arrive_by,
          from_name = x.from_name, from_lat = x.from_lat, from_lon = x.from_lon, to_name = x.to_name, to_lat = x.to_lat, to_lon = x.to_lon,
          patient = x.patient, phone = x.phone, insurer = x.insurer, mobility = x.mobility, oxygen = x.oxygen, escorts = x.escorts, note = x.note,
          prev_drivers = case when t.driver_id is distinct from $3 and t.driver_id is not null then array_append(prev_drivers, t.driver_id) else prev_drivers end,
          driver_id = $3, updated_by = $4, updated_at = now(), version = version + 1, patient_id = $5
        from jsonb_to_record($2) as x(day date, pickup time, arrive_by time,
          from_name text, from_lat float8, from_lon float8, to_name text, to_lat float8, to_lon float8,
          patient text, phone text, insurer text, mobility text, oxygen bool, escorts int, note text)
        where t.id = $1
        returning t.id, t.driver_id, t.day::text, to_char(t.day, 'FMDD. FMMM. ') || to_char(t.pickup, 'HH24:MI ') || t.from_name || ' → ' || t.to_name as label",
    )
    .bind(id)
    .bind(&body)
    .bind(driver)
    .bind(me.id)
    .bind(patient)
    .fetch_one(&mut *tx)
    .await?;
    // Čas, místa a řidič jsou společné celé cestě. Kdo už jede nebo dojel, tomu se plán nemění.
    let mates: Vec<Brief> = sqlx::query_as(
        "update transports t set day = n.day, pickup = n.pickup, arrive_by = n.arrive_by,
          from_name = n.from_name, from_lat = n.from_lat, from_lon = n.from_lon, to_name = n.to_name, to_lat = n.to_lat, to_lon = n.to_lon,
          prev_drivers = case when t.driver_id is distinct from n.driver_id and t.driver_id is not null then array_append(t.prev_drivers, t.driver_id) else t.prev_drivers end,
          driver_id = n.driver_id, updated_by = n.updated_by, updated_at = now(), version = t.version + 1
        from transports n where n.id = $1 and t.trip_id = n.trip_id and t.id <> n.id and t.cancelled_at is null
          and (select status not in ('onboard', 'done') from transport_full where id = t.id)
          and (t.day, t.pickup, t.arrive_by, t.from_name, t.from_lat, t.from_lon, t.to_name, t.to_lat, t.to_lon, t.driver_id)
            is distinct from (n.day, n.pickup, n.arrive_by, n.from_name, n.from_lat, n.from_lon, n.to_name, n.to_lat, n.to_lon, n.driver_id)
        returning t.id, t.driver_id, t.day::text, '' as label",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    for t in &mates {
        log(&app, &me, "Změna společné cesty", t).await?;
    }
    log(&app, &me, if reassigned { "Změna převozu a řidiče" } else { "Změna převozu" }, &new).await?;
    if reassigned {
        notify_driver(&app, old.driver_id, "Převoz odebrán", &old).await?;
        notify_driver(&app, driver, "Nový převoz", &new).await?;
    } else if !started {
        notify_driver(&app, driver, "Změna převozu", &new).await?;
    }
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn cancel_transport(Dispatcher(me): Dispatcher, State(app): State<AppState>, Path((id, version)): Path<(Uuid, i32)>) -> Res<StatusCode> {
    let mut tx = app.db.begin().await?;
    let (old, started) = lock(&mut tx, id, version).await?;
    if started {
        return Err(STARTED);
    }
    sqlx::query("update transports set cancelled_at = now(), updated_by = $2, updated_at = now(), version = version + 1 where id = $1")
        .bind(id)
        .bind(me.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    log(&app, &me, "Zrušení převozu", &old).await?;
    notify_driver(&app, old.driver_id, "Převoz zrušen", &old).await?;
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Close {
    odometer: i32,
    place: String,
}

/// Pro vybitý tablet nebo zapomenuté odstavení vozidla.
pub async fn close_shift(Dispatcher(me): Dispatcher, State(app): State<AppState>, Path(id): Path<Uuid>, Json(body): Json<Close>) -> Res<StatusCode> {
    let mut tx = app.db.begin().await?;
    let closed = sqlx::query("update shifts set ended_at = now() where id = $1 and ended_at is null").bind(id).execute(&mut *tx).await?;
    if closed.rows_affected() == 0 {
        return Err(Error::Status(StatusCode::CONFLICT, "Směna už je uzavřená."));
    }
    sqlx::query("insert into events (id, shift_id, kind, at, odometer, place, note) values (gen_random_uuid(), $1, 'shift_end', now(), $2, $3, $4)")
        .bind(id)
        .bind(body.odometer)
        .bind(body.place)
        .bind(format!("Uzavřel dispečink: {}", me.name))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    audit::write(&app.db, &me, "Uzavření směny řidiče", About::default()).await?;
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Message {
    /// Prázdné = všem řidičům.
    driver_id: Option<Uuid>,
    text: String,
}

pub async fn message(_: Dispatcher, State(app): State<AppState>, Json(body): Json<Message>) -> Res<StatusCode> {
    if body.text.trim().is_empty() {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Zpráva je prázdná."));
    }
    let drivers: Vec<(Uuid,)> =
        sqlx::query_as("select id from users where role = 'ridic' and active and ($1 is null or id = $1)").bind(body.driver_id).fetch_all(&app.db).await?;
    for (driver,) in drivers {
        notify::driver(&app, driver, "Zpráva z dispečinku", body.text.trim(), None).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn read_notifications(_: Dispatcher, State(app): State<AppState>) -> Res<StatusCode> {
    sqlx::query("update notifications set read_at = now() where user_id is null and read_at is null").execute(&app.db).await?;
    app.changed(To::Dispatch, "all");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn save_vehicle(_: Dispatcher, State(app): State<AppState>, Json(body): Json<Value>) -> Res<StatusCode> {
    save(
        &app,
        "insert into vehicles select coalesce(x.id, gen_random_uuid()), x.plate, x.name, x.active
        from jsonb_to_record($1) as x(id uuid, plate text, name text, active bool)
        on conflict (id) do update set plate = excluded.plate, name = excluded.name, active = excluded.active",
        &body,
    )
    .await
}

pub async fn save_place(_: Dispatcher, State(app): State<AppState>, Json(body): Json<Value>) -> Res<StatusCode> {
    save(
        &app,
        "insert into places select coalesce(x.id, gen_random_uuid()), x.name, x.address, x.lat, x.lon
        from jsonb_to_record($1) as x(id uuid, name text, address text, lat float8, lon float8)
        on conflict (id) do update set name = excluded.name, address = excluded.address, lat = excluded.lat, lon = excluded.lon",
        &body,
    )
    .await
}

async fn save(app: &App, sql: &'static str, body: &Value) -> Res<StatusCode> {
    sqlx::query(sql).bind(body).execute(&app.db).await?;
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all");
    Ok(StatusCode::NO_CONTENT)
}

/// Převozy si název i souřadnice kopírují, smazání místa je neovlivní.
pub async fn delete_place(_: Dispatcher, State(app): State<AppState>, Path(id): Path<Uuid>) -> Res<StatusCode> {
    sqlx::query("delete from places where id = $1").bind(id).execute(&app.db).await?;
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all");
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct UserIn {
    id: Option<Uuid>,
    login: String,
    name: String,
    role: String,
    active: bool,
    /// Prázdné = beze změny.
    #[serde(default)]
    password: String,
}

pub async fn save_user(Dispatcher(me): Dispatcher, State(app): State<AppState>, Json(u): Json<UserIn>) -> Res<StatusCode> {
    let bad = |reason| Err(Error::Status(StatusCode::BAD_REQUEST, reason));
    if (u.id.is_none() || !u.password.is_empty()) && u.password.chars().count() < auth::MIN_PASSWORD {
        return bad("Heslo musí mít alespoň 12 znaků.");
    }
    if u.login.contains('@') {
        return bad("Přihlašovací jméno nesmí obsahovat zavináč, odděluje kód firmy.");
    }
    if !matches!(u.role.as_str(), "ridic" | "dispecink") {
        return bad("Neplatná role.");
    }
    if u.id == Some(me.id) && (!u.active || u.role != "dispecink") {
        return bad("Vlastní účet nejde vypnout ani převést na řidiče.");
    }
    let hash = if u.password.is_empty() { None } else { Some(auth::hash(&u.password)) };
    let mut tx = app.db.begin().await?;
    if let Some(id) = u.id {
        sqlx::query("update users set login = $2, name = $3, role = $4, active = $5, password_hash = coalesce($6, password_hash) where id = $1")
            .bind(id)
            .bind(&u.login)
            .bind(&u.name)
            .bind(&u.role)
            .bind(u.active)
            .bind(&hash)
            .execute(&mut *tx)
            .await?;
        // Nové heslo nebo vypnutí účtu odhlásí všechna zařízení. Přístupové klíče ruší až `reset_second`.
        if hash.is_some() || !u.active {
            auth::revoke_all(&mut tx, id).await?;
        }
    } else {
        sqlx::query("insert into users (login, name, role, active, password_hash) values ($1, $2, $3, $4, $5)")
            .bind(&u.login)
            .bind(&u.name)
            .bind(&u.role)
            .bind(u.active)
            .bind(&hash)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    let what = if u.id.is_none() { "založení" } else if !u.active { "vypnutý účet" } else if hash.is_some() { "nové heslo" } else { "úprava" };
    audit::write(&app.db, &me, "Změna uživatele", About { detail: &format!("{}: {what}", u.name), ..About::default() }).await?;
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all"); // odhlášené zařízení se to dozví hned
    Ok(StatusCode::NO_CONTENT)
}

async fn user_name(tx: &mut sqlx::PgConnection, id: Uuid) -> Result<String, Error> {
    let name = sqlx::query_scalar("select name from users where id = $1").bind(id).fetch_optional(tx).await?;
    name.ok_or(Error::Status(StatusCode::NOT_FOUND, "Uživatel neexistuje."))
}

/// Odhlášení na dálku ze všech zařízení.
pub async fn logout_user(Dispatcher(me): Dispatcher, State(app): State<AppState>, Path(id): Path<Uuid>) -> Res<StatusCode> {
    let mut tx = app.db.begin().await?;
    let name = user_name(&mut tx, id).await?;
    auth::revoke_all(&mut tx, id).await?;
    tx.commit().await?;
    audit::write(&app.db, &me, "Odhlášení na dálku", About { detail: &name, ..About::default() }).await?;
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all");
    Ok(StatusCode::NO_CONTENT)
}

/// Pro ztracený telefon s klíčem i kódy. Při dalším přihlášení si uživatel nastaví nové.
pub async fn reset_second(Dispatcher(me): Dispatcher, State(app): State<AppState>, Path(id): Path<Uuid>) -> Res<StatusCode> {
    if id == me.id {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Vlastní druhé ověření změňte v Zabezpečení."));
    }
    let mut tx = app.db.begin().await?;
    let name = user_name(&mut tx, id).await?;
    sqlx::query("delete from passkeys where user_id = $1").bind(id).execute(&mut *tx).await?;
    sqlx::query("update users set totp_secret = null, totp_pending = null where id = $1").bind(id).execute(&mut *tx).await?;
    auth::revoke_all(&mut tx, id).await?;
    tx.commit().await?;
    audit::write(&app.db, &me, "Zrušení druhého ověření", About { detail: &name, ..About::default() }).await?;
    app.changed(To::Dispatch, "all");
    app.changed(To::Drivers, "all");
    Ok(StatusCode::NO_CONTENT)
}
