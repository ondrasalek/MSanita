//! Protokol: kdo si zobrazil nebo změnil údaje. Zapisuje se dřív, než se údaje vydají.
use crate::{AppState, Res, auth::{Dispatcher, User}};
use axum::{Json, extract::{Query, State}};
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

pub const VIEW_DAY: &str = "Zobrazení převozů dne";

#[derive(Default)]
pub struct About<'a> {
    pub detail: &'a str,
    pub transport: Option<Uuid>,
    pub day: Option<&'a str>,
}

pub async fn write(db: &PgPool, user: &User, action: &str, about: About<'_>) -> Result<(), sqlx::Error> {
    insert(db, Some(user.id), &user.ip, action, about, false).await
}

/// Obrazovky se samy obnovují, opakované zobrazení téhož se proto zapíše jednou za hodinu.
/// Po změně převozu v daném dni znovu: kdo měl den otevřený, uviděl nové údaje.
pub async fn view(db: &PgPool, user: &User, action: &str, about: About<'_>) -> Result<(), sqlx::Error> {
    insert(db, Some(user.id), &user.ip, action, about, true).await
}

pub async fn insert(db: &PgPool, user: Option<Uuid>, ip: &str, action: &str, about: About<'_>, once: bool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into audit (user_id, ip, action, detail, transport_id, day)
        select $1, $2, $3, $4, $5, $6::text::date where not $7 or not exists(
          select 1 from audit where at > now() - interval '1 hour' and user_id = $1 and action = $3 and detail = $4
            and transport_id is not distinct from $5 and day is not distinct from $6::text::date
            and at > coalesce((select max(c.at) from audit c where c.transport_id is not null and c.day = $6::text::date), '-infinity'))",
    )
    .bind(user)
    .bind(ip)
    .bind(action)
    .bind(about.detail)
    .bind(about.transport)
    .bind(about.day)
    .bind(once)
    .execute(db)
    .await?;
    Ok(())
}

/// Jeden záznam za celý výpis, dohledatelný i podle jednotlivého převozu.
pub async fn write_many(db: &PgPool, user: &User, action: &str, detail: &str, transports: &[Uuid]) -> Result<(), sqlx::Error> {
    sqlx::query("insert into audit (user_id, ip, action, detail, transports) values ($1, $2, $3, $4, $5)")
        .bind(user.id)
        .bind(&user.ip)
        .bind(action)
        .bind(detail)
        .bind(transports)
        .execute(db)
        .await?;
    Ok(())
}

/// Převozy, které má řidič uložené v zařízení. Jednou za den pro každý převoz.
pub async fn driver_download(db: &PgPool, user: &User) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into audit (user_id, ip, action, transport_id)
        select $1, $2, 'Převoz v zařízení řidiče', t.id from transports t
        where t.driver_id = $1 and t.day between (now() at time zone 'Europe/Prague')::date - 7 and (now() at time zone 'Europe/Prague')::date + 7
          and not exists(select 1 from audit a where a.transport_id = t.id and a.user_id = $1 and a.action = 'Převoz v zařízení řidiče' and a.at > now() - interval '1 day')",
    )
    .bind(user.id)
    .bind(&user.ip)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
pub struct Filter {
    day: Option<String>,
    user: Option<Uuid>,
    transport: Option<Uuid>,
}

/// U převozu jsou i lidé, kteří si zobrazili celý den, ve kterém převoz (tehdy) byl.
pub async fn list(Dispatcher(me): Dispatcher, State(app): State<AppState>, Query(f): Query<Filter>) -> Res<Json<Value>> {
    view(&app.db, &me, "Zobrazení protokolu", About { transport: f.transport, day: None, detail: f.day.as_deref().unwrap_or_default() }).await?;
    let (rows,): (Value,) = sqlx::query_as(
        "with days as (
          select day from audit where transport_id = $3 and day is not null union select day from transports where id = $3
          union select (s.started_at at time zone 'Europe/Prague')::date from events e join shifts s on s.id = e.shift_id where e.transport_id = $3)
        select coalesce(json_agg(r order by r.id desc), '[]') from (
          select a.id, a.at, coalesce(u.name, case when a.action like 'Provozovatel:%' then 'Provozovatel' end) as user_name, a.action, a.detail, a.day, a.ip, t.patient,
            to_char(t.day, 'FMDD. FMMM. ') || to_char(t.pickup, 'HH24:MI') as transport
          from audit a left join users u on u.id = a.user_id left join transports t on t.id = a.transport_id
          where ($1::text is null or (a.at at time zone 'Europe/Prague')::date = $1::text::date)
            and ($2 is null or a.user_id = $2)
            and ($3 is null or a.transport_id = $3 or $3 = any(a.transports) or (a.action = $4 and a.day in (select day from days)
              and a.at >= coalesce((select min(at) from audit where transport_id = $3 and action = 'Založení převozu'), '-infinity')))
          order by a.id desc limit 500) r",
    )
    .bind(&f.day)
    .bind(f.user)
    .bind(f.transport)
    .bind(VIEW_DAY)
    .fetch_one(&app.db)
    .await?;
    Ok(Json(rows))
}
