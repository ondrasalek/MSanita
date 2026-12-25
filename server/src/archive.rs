//! Archiv ukončených převozů, evidence pacientů a export pro vyúčtování.
use crate::{
    AppState, Res,
    audit::{self, About},
    auth::{Dispatcher, User},
};
use axum::{
    Json,
    extract::{Query, State},
    http::header,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Deserialize)]
pub struct Filter {
    from: Option<String>,
    to: Option<String>,
    driver: Option<Uuid>,
    insurer: Option<String>,
    /// ID pacienta (P1001), číslo pojištěnce nebo část jména.
    q: Option<String>,
}

const LIMIT: i64 = 500;

/// Km jsou rozdíl tachometru mezi výjezdem a příjezdem daného pacienta. Při společné jízdě se u pacientů překrývají.
async fn find(db: &PgPool, me: &User, f: &Filter, done_only: bool, limit: Option<i64>, action: &str) -> Result<Vec<Value>, sqlx::Error> {
    let q = f.q.as_deref().unwrap_or_default().trim();
    let code: Option<i32> = q.strip_prefix(['P', 'p']).and_then(|c| c.parse().ok());
    let rows: Vec<Value> = sqlx::query_scalar(
        "select to_jsonb(r) from (
          select t.id, t.trip_id, t.status, t.patient, t.patient_code, t.insurer, t.from_name, t.to_name, t.mobility, t.oxygen, t.escorts,
            to_char(t.day, 'YYYY-MM-DD') as day, coalesce(p.insured_no, '') as insured_no,
            to_char(dep.at at time zone 'Europe/Prague', 'HH24:MI') as departed, to_char(arr.at at time zone 'Europe/Prague', 'HH24:MI') as arrived,
            arr.odometer - dep.odometer as km, v.plate, coalesce(u.name, t.driver_name) as driver_name,
            (select count(distinct a.transport_id) from events a
              join events b on b.shift_id = a.shift_id and b.transport_id = a.transport_id and b.kind = 'arrive' and not b.undone
              where a.shift_id = dep.shift_id and a.kind = 'depart' and not a.undone and a.at < arr.at and b.at > dep.at) as together
          from transport_full t left join patients p on p.id = t.patient_id
          left join lateral (select * from events where transport_id = t.id and kind = 'arrive' and not undone order by at desc limit 1) arr on true
          left join lateral (select * from events where transport_id = t.id and kind = 'depart' and not undone
            and (arr.shift_id is null or shift_id = arr.shift_id) order by at desc limit 1) dep on true
          left join shifts s on s.id = dep.shift_id left join vehicles v on v.id = s.vehicle_id left join users u on u.id = s.driver_id
          where t.status in ('done', 'failed', 'cancelled') and (t.status = 'done' or not $1)
            and ($2::text is null or t.day >= $2::text::date) and ($3::text is null or t.day <= $3::text::date)
            and ($4 is null or coalesce(s.driver_id, t.driver_id) = $4) and ($5::text is null or t.insurer = $5)
            and case when $6::int is not null then p.code = $6
              else $7 = '' or strpos(lower(t.patient), lower($7)) > 0 or (p.insured_no <> '' and p.insured_no = regexp_replace($7, '[ /]', '', 'g')) end
          order by t.day desc, t.pickup desc, t.trip_id, t.id limit $8) r",
    )
    .bind(done_only)
    .bind(&f.from)
    .bind(&f.to)
    .bind(f.driver)
    .bind(&f.insurer)
    .bind(code)
    .bind(q)
    .bind(limit)
    .fetch_all(db)
    .await?;
    let ids: Vec<Uuid> = rows.iter().filter_map(|r| r["id"].as_str()?.parse().ok()).collect();
    let period = [("od", &f.from), ("do", &f.to), ("pojišťovna", &f.insurer)].into_iter().filter_map(|(name, v)| Some(format!(", {name} {}", v.as_ref()?)));
    // Hledané jméno do protokolu nepatří, stačí ID.
    let detail = format!("převozů: {}{}{}", ids.len(), period.collect::<String>(), code.map_or_else(String::new, |c| format!(", pacient P{c}")));
    audit::write_many(db, me, action, &detail, &ids).await?;
    Ok(rows)
}

pub async fn list(Dispatcher(me): Dispatcher, State(app): State<AppState>, Query(f): Query<Filter>) -> Res<Json<Vec<Value>>> {
    Ok(Json(find(&app.db, &me, &f, false, Some(LIMIT), "Zobrazení archivu").await?))
}

const COLUMNS: [(&str, &str); 17] = [
    ("Datum", "day"),
    ("Číslo cesty", "trip_id"),
    ("ID pacienta", "patient_code"),
    ("Jméno pacienta", "patient"),
    ("Číslo pojištěnce", "insured_no"),
    ("Pojišťovna", "insurer"),
    ("Odkud", "from_name"),
    ("Kam", "to_name"),
    ("Výjezd", "departed"),
    ("Příjezd", "arrived"),
    ("Km s pacientem", "km"),
    ("Pacientů společně", "together"),
    ("Pohyblivost", "mobility"),
    ("Kyslík", "oxygen"),
    ("Doprovod", "escorts"),
    ("Vozidlo", "plate"),
    ("Kód převozu", "id"),
];

/// Jen uskutečněné převozy, bez telefonu, poznámek a jména řidiče, které k vyúčtování potřeba nejsou.
pub async fn export(Dispatcher(me): Dispatcher, State(app): State<AppState>, Query(f): Query<Filter>) -> Res<Response> {
    let rows = find(&app.db, &me, &f, true, None, "Export převozů").await?;
    // BOM a středník: jinak český Excel rozbije diakritiku a sloupce.
    let mut csv = String::from("\u{feff}");
    csv.push_str(&COLUMNS.map(|(title, _)| title).join(";"));
    csv.push_str("\r\n");
    for row in &rows {
        csv.push_str(&COLUMNS.map(|(_, key)| cell(key, &row[key])).join(";"));
        csv.push_str("\r\n");
    }
    let headers = [(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CONTENT_DISPOSITION, "attachment; filename=\"prevozy.csv\"")];
    Ok((headers, csv).into_response())
}

fn cell(key: &str, value: &Value) -> String {
    let text = match (key, value) {
        (_, Value::Null) => String::new(),
        ("patient_code", v) => format!("P{v}"),
        ("trip_id", v) => format!("C{v}"),
        ("oxygen", v) => if v == true { "ano" } else { "ne" }.into(),
        // S lomítkem ho Excel nepřevede na číslo a neztratí úvodní nulu.
        ("insured_no", Value::String(s)) if s.len() > 6 => format!("{}/{}", &s[..6], &s[6..]),
        ("mobility", Value::String(s)) => match s.as_str() { "chodici" => "chodící", "sedici" => "sedící", _ => "ležící" }.into(),
        (_, Value::String(s)) => s.clone(),
        (_, v) => v.to_string(),
    };
    // Text začínající těmito znaky by tabulkový procesor spustil jako vzorec.
    let text = if value.is_string() && text.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{text}") } else { text };
    if text.contains([';', '"', '\n', '\r']) { format!("\"{}\"", text.replace('"', "\"\"")) } else { text }
}

#[derive(Deserialize)]
pub struct Search {
    q: String,
}

/// Našeptávač v převozu.
pub async fn patients(Dispatcher(me): Dispatcher, State(app): State<AppState>, Query(s): Query<Search>) -> Res<Json<Vec<Value>>> {
    let q = s.q.trim();
    if q.chars().count() < 2 {
        return Ok(Json(vec![]));
    }
    let rows: Vec<Value> = sqlx::query_scalar(
        "select to_jsonb(r) from (select id, code, name, insured_no, phone, insurer from patients
          where strpos(lower(name), lower($1)) > 0 or 'p' || code = lower($1) or (insured_no <> '' and insured_no = regexp_replace($1, '[ /]', '', 'g'))
          order by name, code limit 10) r",
    )
    .bind(q)
    .fetch_all(&app.db)
    .await?;
    if !rows.is_empty() {
        let codes: Vec<String> = rows.iter().map(|r| format!("P{}", r["code"])).collect();
        audit::view(&app.db, &me, "Vyhledání pacienta", About { detail: &codes.join(", "), ..About::default() }).await?;
    }
    Ok(Json(rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_cells() {
        assert_eq!(cell("patient", &"=1+1".into()), "'=1+1");
        assert_eq!(cell("from_name", &"a;\"b\"".into()), "\"a;\"\"b\"\"\"");
        assert_eq!(cell("insured_no", &"0512311234".into()), "051231/1234");
        assert_eq!(cell("insured_no", &"".into()), "");
        assert_eq!(cell("km", &(-1).into()), "-1");
    }
}
