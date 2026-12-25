use crate::{App, AppState, Error, Res, auth::Driver};
use axum::{
    Json,
    extract::State,
    http::StatusCode,
    response::sse::{Event, KeepAlive, Sse},
};
use serde::Deserialize;
use std::{convert::Infallible, sync::Arc};
use tokio_stream::{Stream, StreamExt, wrappers::BroadcastStream};
use uuid::Uuid;
use web_push::{
    ContentEncoding, HyperWebPushClient, SubscriptionInfo, VapidSignatureBuilder, WebPushClient, WebPushError, WebPushMessage,
    WebPushMessageBuilder,
};

/// Signál „něco se změnilo“. Data si klient stáhne sám, takže ztracený signál nic nepokazí.
#[derive(Clone, Copy, PartialEq)]
pub enum To {
    Dispatch,
    Drivers,
}

pub fn stream(app: &App, to: To) -> Sse<impl Stream<Item = Result<Event, Infallible>> + use<>> {
    let changes = BroadcastStream::new(app.changes.subscribe())
        .filter(move |m| !matches!(m, Ok((t, _)) if *t != to))
        // Při zahlcení fronty (Err) pošleme obecnou změnu, klient si stáhne vše.
        .map(|m| Ok(Event::default().data(m.map_or("all", |(_, what)| what))));
    // První zpráva potvrdí spojení a po výpadku donutí klienta dohnat změny.
    Sse::new(tokio_stream::once(Ok(Event::default().data("all"))).chain(changes)).keep_alive(KeepAlive::default())
}

pub async fn dispatch(app: &App, title: &str, body: &str) -> Result<(), sqlx::Error> {
    sqlx::query("insert into notifications (title, body) values ($1, $2)").bind(title).bind(body).execute(&app.db).await?;
    app.changed(To::Dispatch, "all");
    Ok(())
}

pub async fn driver(app: &AppState, user: Uuid, title: &'static str, body: &str, day: Option<&str>) -> Result<(), sqlx::Error> {
    sqlx::query("insert into notifications (user_id, title, body, day) values ($1, $2, $3, $4::text::date)")
        .bind(user)
        .bind(title)
        .bind(body)
        .bind(day)
        .execute(&app.db)
        .await?;
    app.changed(To::Drivers, "all");
    tokio::spawn(push(app.clone(), user, title));
    Ok(())
}

/// Push jde přes servery Googlu/Applu/Mozilly, proto nese jen obecný titulek bez údajů o pacientovi.
async fn push(app: Arc<App>, user: Uuid, title: &'static str) {
    let subs: Vec<(String, String, String)> =
        match sqlx::query_as("select endpoint, p256dh, auth from push_subscriptions where user_id = $1").bind(user).fetch_all(&app.db).await {
            Ok(subs) => subs,
            Err(e) => return tracing::error!("push: {e}"),
        };
    let client = HyperWebPushClient::new();
    for (endpoint, p256dh, auth) in subs {
        let sub = SubscriptionInfo::new(&endpoint, &p256dh, &auth);
        let result = match message(&app.vapid_private, &app.vapid_subject, &sub, title) {
            Ok(message) => client.send(message).await,
            Err(e) => Err(e),
        };
        match result {
            Ok(()) => {}
            Err(WebPushError::EndpointNotValid(_) | WebPushError::EndpointNotFound(_)) => {
                let _ = sqlx::query("delete from push_subscriptions where endpoint = $1").bind(&endpoint).execute(&app.db).await;
            }
            Err(e) => tracing::warn!("push se nepodařilo doručit: {e}"),
        }
    }
}

fn message(vapid_private: &str, subject: &str, sub: &SubscriptionInfo, title: &str) -> Result<WebPushMessage, WebPushError> {
    let mut vapid = VapidSignatureBuilder::from_base64(vapid_private, sub)?;
    vapid.add_claim("sub", subject);
    let mut message = WebPushMessageBuilder::new(sub);
    message.set_payload(ContentEncoding::Aes128Gcm, title.as_bytes());
    message.set_vapid_signature(vapid.build()?);
    message.set_ttl(4 * 3600);
    message.build()
}

#[derive(Deserialize)]
pub struct Subscription {
    endpoint: String,
    keys: Keys,
}
#[derive(Deserialize)]
struct Keys {
    p256dh: String,
    auth: String,
}

pub async fn subscribe(Driver(user): Driver, State(app): State<AppState>, Json(sub): Json<Subscription>) -> Res<StatusCode> {
    if !allowed_push_endpoint(&sub.endpoint) {
        return Err(Error::Status(StatusCode::BAD_REQUEST, "Nepodporovaná push služba."));
    }
    // Sdílený tablet: odběr vždy patří naposledy přihlášenému řidiči.
    sqlx::query("insert into push_subscriptions values ($1, $2, $3, $4) on conflict (endpoint) do update set user_id = $2, p256dh = $3, auth = $4")
        .bind(sub.endpoint)
        .bind(user.id)
        .bind(sub.keys.p256dh)
        .bind(sub.keys.auth)
        .execute(&app.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Adresu posílá klient a server na ni volá, proto smí mířit jen na známé push služby.
fn allowed_push_endpoint(url: &str) -> bool {
    let Some(host) = url.strip_prefix("https://").and_then(|r| r.split('/').next()) else { return false };
    // Jen znaky hostname: vyloučí user@host, port i ?dotaz.
    if !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.') {
        return false;
    }
    host == "fcm.googleapis.com"
        || [".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"].iter().any(|s| host.ends_with(s))
}

#[cfg(test)]
mod tests {
    #[test]
    fn push_message_is_signed_and_encrypted() {
        // Klíče prohlížeče z příkladu v RFC 8291.
        let sub = web_push::SubscriptionInfo::new(
            "https://fcm.googleapis.com/fcm/send/abc",
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
            "BTBZMqHH6r4Tts7J_aSIgg",
        );
        let message = super::message("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94", "mailto:a@b.cz", &sub, "Nový převoz").unwrap();
        let payload = message.payload.unwrap();
        assert!(payload.crypto_headers.iter().any(|(name, value)| *name == "Authorization" && value.starts_with("vapid t=")));
        assert!(!payload.content.windows(6).any(|w| w == &"převoz".as_bytes()[..6]));
    }

    #[test]
    fn push_endpoint_allowlist() {
        use super::allowed_push_endpoint as ok;
        assert!(ok("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(ok("https://web.push.apple.com/abc"));
        assert!(!ok("http://fcm.googleapis.com/x"));
        assert!(!ok("https://localhost/x"));
        assert!(!ok("https://fcm.googleapis.com@evil.cz/x"));
        assert!(!ok("https://fcm.googleapis.com:80@evil.cz/x"));
        assert!(!ok("https://evil.cz?.push.apple.com/x"));
    }
}
