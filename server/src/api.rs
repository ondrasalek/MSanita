//! Cesty API. Každá firma má vlastní router se svým připojením k databázi.
use crate::{AppState, archive, audit, auth, companies, dispatch, driver, notify, notify::To, second};
use axum::{
    Router,
    extract::State,
    routing::{delete, get, post, put},
};

pub fn company(app: AppState) -> Router {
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
    Router::new().nest("/api/ridic", ridic).nest("/api/dispecink", dispecink).with_state(app)
}

pub fn operator(app: AppState) -> Router {
    let spravce = Router::new()
        .merge(account(auth::OPERATOR))
        .route("/companies", get(companies::list).post(companies::create))
        .route("/companies/update", post(companies::update))
        .route("/companies/dispatchers", post(companies::add_dispatcher))
        .route("/companies/access", post(companies::restore));
    Router::new().nest("/api/spravce", spravce).with_state(app)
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
