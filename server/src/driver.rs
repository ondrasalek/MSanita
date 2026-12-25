use crate::{App, AppState, Error, Res, audit, auth::Driver, notify, notify::To};
use axum::{Json, extract::State, http::StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

/// Vše, co řidič potřebuje, aby mohl pracovat bez signálu.
pub async fn snapshot(Driver(me): Driver, State(app): State<AppState>) -> Res<Json<Value>> {
    audit::driver_download(&app.db, &me).await?;
    let (mut data,): (Value,) = sqlx::query_as(
        "with d as (select (now() at time zone 'Europe/Prague')::date as today),
        my_shifts as (select f.* from shift_full f where f.driver_id = $1 and (f.ended_at is null or f.started_at > now() - interval '7 days'))
        select json_build_object(
          'shifts', (select coalesce(json_agg(s order by s.started_at), '[]') from my_shifts s),
          'vehicles', (select coalesce(json_agg(v order by v.plate), '[]') from (
            select v.id, v.plate, v.name, l.odometer, l.place from vehicles v left join lateral (
              select e.odometer, e.place from events e join shifts s on s.id = e.shift_id
              where s.vehicle_id = v.id and e.odometer is not null and not e.undone order by e.at desc limit 1) l on true
            where v.active) v),
          'places', (select coalesce(json_agg(p order by p.name), '[]') from places p),
          'transports', (select coalesce(json_agg(
            -- Plán kolegů je jen pro přehled jízd, údaje o cizích pacientech do zařízení nepatří.
            case when t.mine then to_jsonb(t) else to_jsonb(t)
              || '{\"patient\": \"\", \"phone\": \"\", \"insurer\": \"\", \"note\": \"\", \"failed_note\": null, \"mobility\": null, \"oxygen\": false, \"escorts\": 0, \"patient_id\": null, \"patient_code\": null}' end order by t.day, t.pickup), '[]')
            from (select f.*, (f.driver_id is not distinct from $1 or f.id in (
                select e.transport_id from events e join my_shifts s on s.id = e.shift_id where e.transport_id is not null)) as mine
              from transport_full f, d where f.day between d.today - 7 and d.today + 7) t),
          'notifications', (select coalesce(json_agg(n order by n.created_at desc), '[]') from (
            select id, title, body, to_char(day, 'YYYY-MM-DD') as day, created_at, read_at from notifications
            where user_id = $1 order by created_at desc limit 50) n))",
    )
    .bind(me.id)
    .fetch_one(&app.db)
    .await?;
    data["me"] = json!({ "id": me.id, "name": me.name });
    data["map"] = app.map_manifest();
    data["push_key"] = json!(app.vapid_public);
    Ok(Json(data))
}

#[derive(Deserialize)]
pub struct Batch {
    events: Vec<Event>,
    positions: Value,
}

#[derive(Deserialize)]
pub struct Event {
    pub id: Uuid,
    pub shift_id: Uuid,
    pub kind: String,
    pub at: String,
    pub odometer: Option<i32>,
    pub place: Option<String>,
    pub transport_id: Option<Uuid>,
    pub ref_id: Option<Uuid>,
    #[serde(default)]
    pub note: String,
    /// Jen u shift_start.
    pub vehicle_id: Option<Uuid>,
}

/// Přijme frontu ze zařízení. Každá událost má vlastní výsledek, aby jedna vadná nezablokovala ostatní.
pub async fn sync(Driver(me): Driver, State(app): State<AppState>, Json(batch): Json<Batch>) -> Res<Json<Value>> {
    let mut rejected = vec![];
    for event in &batch.events {
        match ingest(&app, me.id, &me.name, event).await {
            Ok(()) => {}
            // Trvalá chyba dat: opakování nepomůže. Ostatní chyby (výpadek databáze) vrátí 500 a zařízení to zkusí znovu.
            Err(e @ (Error::Status(..) | Error::Data(_))) => rejected.push(json!({ "id": event.id, "reason": e.to_string() })),
            Err(e) => return Err(e),
        }
    }
    sqlx::query(
        "insert into positions select x.shift_id, x.at, x.lat, x.lon, x.speed, x.accuracy
        from jsonb_to_recordset($1) as x(shift_id uuid, at timestamptz, lat float8, lon float8, speed float8, accuracy float8)
        join shifts s on s.id = x.shift_id and s.driver_id = $2 on conflict do nothing",
    )
    .bind(&batch.positions)
    .bind(me.id)
    .execute(&app.db)
    .await?;
    app.changed(To::Dispatch, if batch.events.is_empty() { "positions" } else { "all" });
    if !batch.events.is_empty() {
        app.changed(To::Drivers, "all");
    }
    Ok(Json(json!({ "rejected": rejected })))
}

async fn ingest(app: &App, me: Uuid, name: &str, e: &Event) -> Result<(), Error> {
    let bad = |reason| Err(Error::Status(StatusCode::BAD_REQUEST, reason));
    let mut alerts = vec![];
    let mut tx = app.db.begin().await?;

    if e.kind == "shift_start" {
        let new = sqlx::query("insert into shifts (id, driver_id, vehicle_id, started_at) values ($1, $2, $3, $4::text::timestamptz) on conflict do nothing")
            .bind(e.shift_id)
            .bind(me)
            .bind(e.vehicle_id)
            .bind(&e.at)
            .execute(&mut *tx)
            .await?;
        if new.rows_affected() > 0 {
            // Offline zařízení nemůže vědět, že vozidlo je obsazené. Záznam přijmeme a rozhodne dispečer.
            let other: Option<(String, String)> = sqlx::query_as(
                "select plate, driver_name from shift_full where id <> $1 and ended_at is null and (vehicle_id = $2 or driver_id = $3) limit 1",
            )
            .bind(e.shift_id)
            .bind(e.vehicle_id)
            .bind(me)
            .fetch_optional(&mut *tx)
            .await?;
            if let Some((plate, driver)) = other {
                alerts.push(("Souběžná směna", format!("{name} zahájil(a) směnu, ale stále běží směna: {driver}, vozidlo {plate}.")));
            }
        }
    }
    let owner: Option<(Uuid,)> = sqlx::query_as("select driver_id from shifts where id = $1").bind(e.shift_id).fetch_optional(&mut *tx).await?;
    if owner.is_none_or(|(d,)| d != me) {
        return bad("Směna neexistuje nebo patří jinému řidiči.");
    }

    let needs_transport = matches!(e.kind.as_str(), "at_pickup" | "depart" | "arrive" | "failed");
    if needs_transport && e.transport_id.is_none() {
        return bad("Chybí převoz.");
    }
    if e.odometer.is_none() && matches!(e.kind.as_str(), "shift_start" | "at_pickup" | "depart" | "arrive" | "free_arrive" | "shift_end") {
        return bad("Chybí stav tachometru.");
    }
    let new = sqlx::query(
        "insert into events (id, shift_id, kind, at, odometer, place, transport_id, ref_id, note)
        values ($1, $2, $3, $4::text::timestamptz, $5, $6, $7, $8, $9) on conflict (id) do nothing",
    )
    .bind(e.id)
    .bind(e.shift_id)
    .bind(&e.kind)
    .bind(&e.at)
    .bind(e.odometer)
    .bind(&e.place)
    .bind(e.transport_id)
    .bind(e.ref_id)
    .bind(&e.note)
    .execute(&mut *tx)
    .await?;
    if new.rows_affected() == 0 {
        return Ok(()); // opakované odeslání
    }

    match e.kind.as_str() {
        "undo" => {
            sqlx::query("update events set undone = true where id = $1 and shift_id = $2 and kind not in ('shift_start', 'shift_end')")
                .bind(e.ref_id)
                .bind(e.shift_id)
                .execute(&mut *tx)
                .await?;
        }
        "shift_end" => {
            sqlx::query("update shifts set ended_at = $2::text::timestamptz where id = $1").bind(e.shift_id).bind(&e.at).execute(&mut *tx).await?;
        }
        _ => {}
    }

    if let Some(transport) = e.transport_id {
        let row: Option<(bool, bool, String)> = sqlx::query_as(
            "select coalesce(driver_id = $2, false), cancelled_at is not null, to_char(pickup, 'HH24:MI') || ' ' || from_name || ' → ' || to_name
            from transports where id = $1 and (driver_id = $2 or $2 = any(prev_drivers))",
        )
        .bind(transport)
        .bind(me)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((assigned, cancelled, label)) = row else { return bad("Převoz nebyl tomuto řidiči přidělen.") };
        match e.kind.as_str() {
            "depart" if cancelled => alerts.push(("Pozor: odvezen zrušený převoz", format!("{name}: {label}"))),
            "depart" if !assigned => alerts.push(("Pozor: převoz vykonal původní řidič", format!("{name}: {label}"))),
            "failed" => alerts.push(("Převoz se neuskutečnil", format!("{name}: {label}. {}", e.note))),
            _ => {}
        }
    }
    tx.commit().await?;
    for (title, body) in alerts {
        notify::dispatch(app, title, &body).await?;
    }
    Ok(())
}

pub async fn read_notifications(Driver(me): Driver, State(app): State<AppState>) -> Res<StatusCode> {
    sqlx::query("update notifications set read_at = now() where user_id = $1 and read_at is null").bind(me.id).execute(&app.db).await?;
    Ok(StatusCode::NO_CONTENT)
}
