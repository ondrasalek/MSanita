//! Mazání osobních údajů po uplynutí lhůty. Bez nastavené lhůty se nemaže nic.
use sqlx::PgPool;
use std::{env, time::Duration};

fn days(key: &str) -> Result<Option<i32>, String> {
    match env::var(key).unwrap_or_default().trim() {
        "" => Ok(None),
        v => v.parse().ok().filter(|d| *d > 0).map(Some).ok_or(format!("{key} musí být kladný počet dní.")),
    }
}

pub fn start(db: PgPool) -> Result<(), String> {
    let (positions, patients, audit) = (days("KEEP_POSITIONS_DAYS")?, days("KEEP_PATIENTS_DAYS")?, days("KEEP_AUDIT_DAYS")?);
    tokio::spawn(async move {
        let mut hourly = tokio::time::interval(Duration::from_secs(3600));
        loop {
            hourly.tick().await;
            if let Err(e) = clean(&db, positions, patients, audit).await {
                tracing::error!("mazání starých údajů: {e}");
            }
        }
    });
    Ok(())
}

async fn clean(db: &PgPool, positions: Option<i32>, patients: Option<i32>, audit: Option<i32>) -> sqlx::Result<()> {
    if let Some(days) = positions {
        sqlx::query("delete from positions where at < now() - make_interval(days => $1)").bind(days).execute(db).await?;
    }
    if let Some(days) = audit {
        sqlx::query("delete from audit where at < now() - make_interval(days => $1)").bind(days).execute(db).await?;
    }
    let Some(days) = patients else { return Ok(()) };
    let mut tx = db.begin().await?;
    // Kniha jízd zůstává (km, časy, počty osob). Mizí pacient a adresy, které nejsou v číselníku míst (typicky bydliště).
    for sql in [
        "update events e set note = '', place = case when place is null or exists(select 1 from places where name = place) then place else 'Adresa odstraněna' end
          from shifts s where s.id = e.shift_id and s.ended_at < now() - make_interval(days => $1)
          and (e.note <> '' or e.place not in (select name from places union select 'Adresa odstraněna'))",
        "update transports t set patient = 'Odstraněno', patient_id = null, phone = '', insurer = '', note = '', mobility = 'sedici', oxygen = false,
          from_name = case when f then from_name else 'Adresa odstraněna' end, from_lat = case when f then from_lat end, from_lon = case when f then from_lon end,
          to_name = case when g then to_name else 'Adresa odstraněna' end, to_lat = case when g then to_lat end, to_lon = case when g then to_lon end
          from (select id as tid, exists(select 1 from places where name = from_name) f, exists(select 1 from places where name = to_name) g from transports) x
          where x.tid = t.id and t.patient <> 'Odstraněno' and t.day < current_date - $1",
        "delete from patients p where created_at < now() - make_interval(days => $1) and not exists(select 1 from transports where patient_id = p.id)",
        "delete from notifications where created_at < now() - make_interval(days => $1)",
    ] {
        sqlx::query(sql).bind(days).execute(&mut *tx).await?;
    }
    tx.commit().await
}
