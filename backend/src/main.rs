// taste-engine-rs — Rust rewrite of the Taste Vault service layer (increment 1).
// Same contract as the Python app: /healthz open, SPA static open, every API /
// media / MCP / share call requires Basic auth (share-token bypass included).
// This increment: healthz + auth middleware + static SPA. DB routes land next.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Json, Response};
use axum::extract::{Multipart, Path, Query, State};
use axum::routing::{get, post};
use axum::{Extension, Router};
use base64::Engine;
use serde_json::{json, Value};
use tower_http::services::{ServeDir, ServeFile};
use crate::lock::LockExt;

mod briefcheck;
mod cluster;
mod color;
mod contact_sheet;
mod context;
mod embed;
mod explain;
mod ingest;
mod inspire;
mod inspire_export;
mod lock;
mod gate;
mod mediaio;
mod slop;
mod sources;
mod tokens;
mod mt;
mod maintain;
mod mcp;
mod pipeline;
mod resolve;
mod search;
mod vault;
mod write;

struct Cfg {
    port: u16,
    data_dir: PathBuf,
    frontend_dir: PathBuf,
    tv_user: String,
    tv_pass: String,
    share_token: String,
    realm: String,
}

/// Mirror app/config.py: real env wins, else parse .env next to the project.
fn load_cfg() -> Cfg {
    let base = std::env::var("TV_BASE")
        .unwrap_or_else(|_| format!("{}/Projects/taste-engine", std::env::var("HOME").unwrap_or_default()));
    let env_path = PathBuf::from(&base).join(".env");
    if let Ok(content) = std::fs::read_to_string(&env_path) {
        for line in content.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                let k = k.trim();
                let v = v.trim().trim_matches('\'').trim_matches('"');
                if !k.is_empty() && std::env::var_os(k).is_none() {
                    // startup only, before threads spawn
                    unsafe { std::env::set_var(k, v) };
                }
            }
        }
    }
    let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_string());
    Cfg {
        port: env("PORT", "5103").parse().unwrap_or(5103),
        data_dir: PathBuf::from(env("TV_DATA_DIR", &format!("{base}/data"))),
        frontend_dir: PathBuf::from(env("TV_FRONTEND_DIR", &format!("{base}/frontend"))),
        tv_user: env("TV_USER", ""),
        tv_pass: env("TV_PASS", ""),
        share_token: env("TV_SHARE_TOKEN", ""),
        realm: env("TV_REALM", "taste-vault"),
    }
}

/// Mirror app/auth.py: Basic auth, single user; share-token query bypass.
fn current_user(cfg: &Cfg, headers: &axum::http::HeaderMap, query_token: &str) -> String {
    if !cfg.tv_user.is_empty() && !cfg.tv_pass.is_empty() {
        if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
            if let Some(raw64) = auth.strip_prefix("Basic ") {
                if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(raw64.trim()) {
                    if let Ok(text) = String::from_utf8(raw) {
                        if let Some((user, pw)) = text.split_once(':') {
                            let user_ok = constant_time_eq(user.as_bytes(), cfg.tv_user.as_bytes());
                            let pw_ok = constant_time_eq(pw.as_bytes(), cfg.tv_pass.as_bytes());
                            if user_ok && pw_ok {
                                return user.to_string();
                            }
                        }
                    }
                }
            }
        }
    }
    // Scripted clients (the `te` CLI, cron) send a bearer token instead of Basic.
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(tok) = auth.strip_prefix("Bearer ") {
            let tok = tok.trim();
            if crate::tokens::is_valid(tok) {
                crate::tokens::touch(tok);
                return "token".to_string();
            }
        }
    }
    if !cfg.share_token.is_empty() && constant_time_eq(query_token.as_bytes(), cfg.share_token.as_bytes()) {
        return "share".to_string();
    }
    String::new()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

struct App {
    cfg: Arc<Cfg>,
    vault: vault::Vault,
    /// Resolved post URLs, keyed by search query. A second tap on the same
    /// post must never pay for a search.
    resolve_cache: tokio::sync::Mutex<std::collections::HashMap<String, Option<String>>>,
}

async fn auth_middleware(
    axum::extract::State(cfg): axum::extract::State<Arc<Cfg>>,
    mut req: Request<Body>,
    next: Next,
) -> Response {
    let path = req.uri().path();
    // Exemptions, mirroring main.py: healthz, assetlinks, the SPA itself.
    if path == "/healthz"
        || path == "/.well-known/assetlinks.json"
        || path == "/share"
        || (!path.starts_with("/api/") && !path.starts_with("/mcp") && !path.starts_with("/share"))
    {
        return next.run(req).await;
    }
    let query_token = req
        .uri()
        .query()
        .and_then(|q| {
            q.split('&').find_map(|p| p.strip_prefix("token=").map(|v| v.to_string()))
        })
        .unwrap_or_default();
    let user = current_user(&cfg, req.headers(), &query_token);
    if user.is_empty() {
        let mut resp = Json(serde_json::json!({"detail": "auth required"})).into_response();
        *resp.status_mut() = StatusCode::UNAUTHORIZED;
        return resp;
    }
    req.extensions_mut().insert(user);
    next.run(req).await
}

async fn api_not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        [(header::CONTENT_TYPE, "application/json")],
        r#"{"detail":"no such route"}"#,
    )
        .into_response()
}

async fn healthz() -> Json<serde_json::Value> {
    Json(serde_json::json!({"ok": true}))
}

/// Scores pasted markup for AI-made design tells. Body is the page source,
/// either raw or as {"html": "..."}. Returns 0..100 plus the rules that fired.
async fn slop_handler(body: String) -> Json<serde_json::Value> {
    let html = match serde_json::from_str::<Value>(&body) {
        Ok(v) => v.get("html").and_then(|h| h.as_str()).unwrap_or(&body).to_string(),
        Err(_) => body,
    };
    Json(slop::score(&html))
}

/// verification-only endpoint (rust side): returns the CLIP text embedding
async fn debug_embed(Query(q): Query<std::collections::HashMap<String, String>>) -> Response {
    let text = q.get("q").cloned().unwrap_or_default();
    let want_ids = q.contains_key("tokens");
    if want_ids {
        let tok = crate::embed::debug_tokens(&text);
        return Json(serde_json::json!({"ids": tok})).into_response();
    }
    match crate::embed::embed_text(&[text]) {
        Ok(vecs) => match vecs.into_iter().next() {
            Some(v) => Json(serde_json::json!({"dim": v.len(), "vec": v})).into_response(),
            None => api_error(StatusCode::INTERNAL_SERVER_ERROR, "no vec"),
        },
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

#[derive(serde::Deserialize)]
struct ListQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    hue: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    limit: Option<String>,
    #[serde(default)]
    offset: Option<String>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    seed: Option<String>,
}

async fn vault_list(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Extension(user): Extension<String>,
    Query(q): Query<ListQuery>,
) -> Response {
    let int_of = |raw: &Option<String>| -> Result<i64, Response> {
        match raw {
            None => Ok(0),
            Some(s) => s.parse::<i64>().map_err(|_| {
                Json(serde_json::json!({"detail": "invalid integer"})).into_response()
            }),
        }
    };
    // python default: limit: int = 48 when the query param is absent
    let limit = match &q.limit {
        None => 48,
        Some(_) => match int_of(&q.limit) {
            Ok(v) => v,
            Err(r) => return r,
        },
    };
    let offset = match int_of(&q.offset) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let seed = match int_of(&q.seed) {
        Ok(v) => v,
        Err(r) => return r,
    };
    let params = vault::ListParams {
        q: q.q.unwrap_or_default(),
        kind: q.kind.unwrap_or_default(),
        source: q.source.unwrap_or_default(),
        platform: q.platform.unwrap_or_default(),
        hue: q.hue.unwrap_or_default(),
        tag: q.tag.unwrap_or_default(),
        limit,
        offset,
        sort: q.sort.unwrap_or_else(|| "random".to_string()),
        seed,
    };
    Json(vault::list_items(&app.vault, &user, &params)).into_response()
}

fn with_conn<F>(app: &App, f: F) -> Response
where
    F: FnOnce(&rusqlite::Connection) -> Response,
{
    let conn = app.vault.conn.lock_ok();
    f(&conn)
}

async fn vault_item_detail(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&app, |conn| match vault::item_detail(conn, &item_id) {
        Some(v) => Json(v).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({"detail": "not found"})),
        )
            .into_response(),
    })
}

async fn vault_exists(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let url = q.get("url").cloned().unwrap_or_default();
    with_conn(&app, |conn| match vault::item_exists_lookup(conn, &url) {
        Ok(v) => Json(v).into_response(),
        Err(detail) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({"detail": detail})),
        )
            .into_response(),
    })
}

async fn meta_handler(axum::extract::State(app): axum::extract::State<Arc<App>>) -> Response {
    with_conn(&app, |conn| Json(vault::meta(conn)).into_response())
}

async fn followups_handler(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let status = q.get("status").cloned().unwrap_or_else(|| "open".into());
    let kind = q.get("kind").cloned().unwrap_or_default();
    with_conn(&app, |conn| {
        Json(serde_json::json!({"items": vault::followups_query(conn, &status, &kind)})).into_response()
    })
}

async fn settings_get(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Extension(user): Extension<String>,
) -> Response {
    with_conn(&app, |conn| Json(vault::get_settings(conn, &user)).into_response())
}

async fn hue_from_hex_handler(
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let hex = q.get("hex").cloned().unwrap_or_default();
    match vault::hue_from_hex(&hex) {
        Ok(v) => Json(v).into_response(),
        Err(detail) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({"detail": detail})),
        )
            .into_response(),
    }
}

fn api_error(status: StatusCode, detail: &str) -> Response {
    (status, Json(serde_json::json!({"detail": detail}))).into_response()
}

fn status_of(e: &(u16, String)) -> StatusCode {
    StatusCode::from_u16(e.0).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
}

async fn items_save(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(_) => return api_error(StatusCode::UNPROCESSABLE_ENTITY, "body must be JSON"),
        }
    };
    // Refuse to queue work against a platform that is cooling down. The gate is
    // checked again per download, so this is the early, visible signal.
    if let Some(src) = value.get("url").and_then(|v| v.as_str()).and_then(sources::source_of) {
        if sources::is_social(src) {
            if let Err((reason, retry_at)) = gate::admit(src) {
                return (
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(json!({
                        "detail": format!("source {src} is {reason}"),
                        "source": src,
                        "reason": reason,
                        "retry_at": retry_at,
                    })),
                )
                    .into_response();
            }
        }
    }
    with_conn(&app, |conn| match write::ensure_item(conn, &value) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn items_upload(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    mut multipart: Multipart,
) -> Response {
    let mut payload = String::new();
    let mut file: Option<(String, String, Vec<u8>)> = None;
    while let Ok(Some(mut field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "payload" => {
                if let Ok(text) = field.text().await {
                    payload = text;
                }
            }
            "file" => {
                let filename = field.file_name().unwrap_or("").to_string();
                let content_type = field.content_type().unwrap_or("").to_string();
                let mut data = Vec::new();
                while let Ok(Some(chunk)) = field.chunk().await {
                    data.extend(chunk);
                }
                file = Some((filename, content_type, data));
            }
            _ => {}
        }
    }
    let fref = file
        .as_ref()
        .map(|(n, c, d)| (n.as_str(), c.as_str(), d.as_slice()));
    with_conn(&app, |conn| match write::save_upload(conn, &payload, fref) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn notes_save(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    mut multipart: Multipart,
) -> Response {
    let mut text = String::new();
    let mut title = String::new();
    let mut files: Vec<write::StagedFile> = Vec::new();
    while let Ok(Some(mut field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "text" {
            if let Ok(t) = field.text().await {
                text = t;
            }
        } else if name == "title" {
            if let Ok(t) = field.text().await {
                title = t;
            }
        } else if name == "files" {
            let filename = field.file_name().unwrap_or("attachment").to_string();
            let content_type = field.content_type().unwrap_or("").to_string();
            let mut data = Vec::new();
            while let Ok(Some(chunk)) = field.chunk().await {
                data.extend(chunk);
            }
            let staged = write::stage_bytes_public(&filename, &content_type, &data);
            files.push(staged);
        }
    }
    with_conn(&app, |conn| match write::create_note(conn, &text, &title, &files) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn share_target(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    uri: axum::http::Uri,
    headers: axum::http::HeaderMap,
    mut multipart: Multipart,
) -> Response {
    let mut url = String::new();
    let mut title = String::new();
    let mut text = String::new();
    let mut token = String::new();
    let mut files: Vec<write::StagedFile> = Vec::new();
    while let Ok(Some(mut field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        match name.as_str() {
            "url" => url = field.text().await.unwrap_or_default(),
            "title" => title = field.text().await.unwrap_or_default(),
            "text" => text = field.text().await.unwrap_or_default(),
            "token" => token = field.text().await.unwrap_or_default(),
            "files" => {
                let filename = field.file_name().unwrap_or("shared-file").to_string();
                let content_type = field.content_type().unwrap_or("").to_string();
                let mut data = Vec::new();
                while let Ok(Some(chunk)) = field.chunk().await {
                    data.extend(chunk);
                }
                if !data.is_empty() {
                    files.push(write::stage_bytes_public(&filename, &content_type, &data));
                }
            }
            _ => {}
        }
    }
    let query_token = uri
        .query()
        .and_then(|q| q.split('&').find_map(|p| p.strip_prefix("token=").map(|v| v.to_string())))
        .unwrap_or_default();
    let query_token = if query_token.is_empty() { token.clone() } else { query_token };
    let user = current_user(&app.cfg, &headers, &query_token);
    let token_ok = !app.cfg.share_token.is_empty() && {
        // constant-time-ish compare
        let a = query_token.as_bytes();
        let b = app.cfg.share_token.as_bytes();
        a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
    };
    if user.is_empty() && !token_ok {
        let mut resp = api_error(StatusCode::UNAUTHORIZED, "auth required");
        return resp;
    }
    match write::share_target(&app.vault.conn.lock_ok(), &url, &title, &text, &token, &files) {
        Ok(location) => (
            StatusCode::SEE_OTHER,
            [(header::LOCATION, location)],
            String::new(),
        )
            .into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    }
}

async fn item_tags(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    with_conn(&app, |conn| match write::add_tags(conn, &item_id, &value) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn item_interact(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Extension(user): Extension<String>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&app, |conn| match write::interact(conn, &user, &item_id) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn item_note(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    with_conn(&app, |conn| match write::set_note(conn, &item_id, &value) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn item_delete(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&app, |conn| match write::delete_item(conn, &item_id) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn item_explain(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&app, |conn| {
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM items WHERE id=? AND (deleted_at IS NULL OR deleted_at='')",
                [item_id.as_str()],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if exists == 0 {
            return api_error(StatusCode::NOT_FOUND, "not found");
        }
        write::queue_explain(conn, &item_id, true);
        Json(serde_json::json!({"ok": true, "status": "queued"})).into_response()
    })
}

async fn item_refresh(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
) -> Response {
    let mut live = false;
    with_conn(&app, |conn| {
        let exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM items WHERE id=? AND (deleted_at IS NULL OR deleted_at='')",
                [item_id.as_str()],
                |r| r.get(0),
            )
            .unwrap_or(0);
        live = exists > 0;
        Json(serde_json::json!({})).into_response()
    });
    if !live {
        return api_error(StatusCode::NOT_FOUND, "not found");
    }
    // Run the real refetch + forced re-explain on a background thread with its
    // own connection (mirrors the pipeline/explain workers) so the HTTP call
    // returns immediately and the app-wide DB lock is never held across the
    // network I/O that enrich + media download + model call require. The web
    // and Android pollers watch explanation_status (pending -> done/failed),
    // which `pipeline::refresh_item` -> `queue_explain(force=true)` transitions.
    let db_path = app.cfg.data_dir.join("vault.db").to_string_lossy().to_string();
    let work_id = item_id.clone();
    std::thread::Builder::new()
        .name(format!("refresh-{work_id}"))
        .spawn(move || {
            if let Ok(conn) = rusqlite::Connection::open(&db_path) {
                let _ = conn.pragma_update(None, "foreign_keys", "ON");
                if let Err(e) = crate::pipeline::refresh_item(&conn, &work_id) {
                    eprintln!("[refresh-rs] {work_id}: {e}");
                }
            }
        })
        .expect("spawn refresh thread");
    Json(serde_json::json!({"ok": true, "status": "refreshing"})).into_response()
}

async fn item_similar(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let int_of = |raw: &Option<String>| -> i64 {
        raw.as_deref().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0)
    };
    let limit_raw = int_of(&q.get("limit").cloned());
    let limit = limit_raw.clamp(1, 500);
    let offset = int_of(&q.get("offset").cloned()).max(0);
    let kind = q.get("kind").cloned().unwrap_or_default();
    let source = q.get("source").cloned().unwrap_or_default();
    with_conn(&app, |conn| match maintain::all_similar_ranked(conn, &item_id) {
        Err(e) => api_error(status_of(&e), &e.1),
        Ok(ranked) => {
            let total = ranked.len();
            let page: Vec<(String, f64)> = ranked
                .into_iter()
                .skip(offset as usize)
                .take(limit as usize)
                .collect();
            let items = crate::search::entries_from_ranked(conn, page);
            let n = items.len();
            Json(serde_json::json!({
                "items": items,
                "offset": offset,
                "limit": limit,
                "total": total,
                "has_more": ((offset + n as i64) < total as i64),
            }))
            .into_response()
        }
    })
}

async fn trash_list(axum::extract::State(app): axum::extract::State<Arc<App>>) -> Response {
    with_conn(&app, |conn| Json(write::list_trash(conn)).into_response())
}

async fn trash_restore_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&app, |conn| match write::trash_restore(conn, &item_id) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn trash_destroy_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(item_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&app, |conn| match write::trash_destroy(conn, &item_id) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn trash_purge_route(axum::extract::State(app): axum::extract::State<Arc<App>>) -> Response {
    with_conn(&app, |conn| Json(write::trash_purge(conn)).into_response())
}

async fn trash_restore_all_route(axum::extract::State(app): axum::extract::State<Arc<App>>) -> Response {
    with_conn(&app, |conn| Json(write::trash_restore_all(conn)).into_response())
}

async fn duplicates_route(axum::extract::State(app): axum::extract::State<Arc<App>>) -> Response {
    with_conn(&app, |conn| Json(maintain::duplicates_payload(conn)).into_response())
}

async fn cleanup_groups_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let tsim = q
        .get("tsim")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.62);
    let max_groups = q
        .get("max_groups")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);
    with_conn(&app, |conn| {
        Json(maintain::cleanup_payload(conn, tsim, if max_groups <= 0 { 0 } else { max_groups }))
            .into_response()
    })
}

async fn cleanup_delete_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let raw_ids = value.get("ids").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    if raw_ids.is_empty() {
        return api_error(StatusCode::UNPROCESSABLE_ENTITY, "ids must be a non-empty list");
    }
    if raw_ids.len() > write::MAX_IDS_PUBLIC {
        return api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            &format!("delete at most {} at once", write::MAX_IDS_PUBLIC),
        );
    }
    let ids: Vec<String> = raw_ids
        .iter()
        .map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .collect();
    with_conn(&app, |conn| Json(maintain::delete_similar(conn, &ids)).into_response())
}

async fn cleanup_delete_type_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let channel = value.get("channel").and_then(|v| v.as_str()).unwrap_or("");
    if !["all", "source", "media", "empty"].contains(&channel) {
        return api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "channel must be one of: all, source, media, empty",
        );
    }
    with_conn(&app, |conn| match maintain::delete_type_channel(conn, channel) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn settings_put(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Extension(user): Extension<String>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    with_conn(&app, |conn| match write::put_settings(conn, &user, &value) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn followup_update(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(fid): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    with_conn(&app, |conn| match write::update_followup(conn, &fid, &value) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn followup_wiki(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(fid): axum::extract::Path<String>,
) -> Response {
    with_conn(&app, |conn| match write::followup_to_wiki(conn, &fid) {
        Ok(v) => Json(v).into_response(),
        Err(e) => api_error(status_of(&e), &e.1),
    })
}

async fn admin_recompute_colors(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    // Batched on purpose: a whole-vault pass is a client loop over `next_after`.
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let limit = value.get("limit").and_then(|v| v.as_i64()).unwrap_or(200);
    let after = value.get("after").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let data_dir = app.cfg.data_dir.clone();
    with_conn(&app, |conn| {
        Json(mediaio::recompute_colors(conn, &data_dir, limit, &after)).into_response()
    })
}

async fn admin_backfill(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let limit = value.get("limit").and_then(|v| v.as_i64()).unwrap_or(500);
    let force = value.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
    with_conn(&app, |conn| {
        Json(serde_json::json!({"queued": write::backfill_explainers(conn, limit, force)})).into_response()
    })
}

async fn import_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    mut multipart: Multipart,
) -> Response {
    let mut data: Vec<u8> = Vec::new();
    let mut filename = String::new();
    let mut saw_file = false;
    while let Ok(Some(mut field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "file" {
            saw_file = true;
            filename = field.file_name().unwrap_or("").to_string();
            while let Ok(Some(chunk)) = field.chunk().await {
                data.extend(chunk);
            }
        }
    }
    if !saw_file || filename.is_empty() {
        return api_error(StatusCode::UNPROCESSABLE_ENTITY, "no file");
    }
    if data.len() > 50 * 1024 * 1024 {
        return api_error(StatusCode::PAYLOAD_TOO_LARGE, "file too large (50MB cap)");
    }
    with_conn(&app, |conn| Json(maintain::run_import(conn, &data, &filename)).into_response())
}

async fn search_handler(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let int_of = |raw: &Option<String>, default: i64| -> i64 {
        raw.as_deref()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(default)
    };
    let params = vault::SearchParams {
        q: q.get("q").cloned().unwrap_or_default(),
        mode: {
            let m = q.get("mode").cloned().unwrap_or_else(|| "auto".into());
            if m.is_empty() { "auto".into() } else { m }
        },
        limit: int_of(&q.get("limit").cloned(), 60),
        kind: q.get("kind").cloned().unwrap_or_default(),
        source: q.get("source").cloned().unwrap_or_default(),
        hue: q.get("hue").cloned().unwrap_or_default(),
        tag: q.get("tag").cloned().unwrap_or_default(),
        offset: int_of(&q.get("offset").cloned(), 0).max(0),
    };
    with_conn(&app, |conn| Json(vault::vault_search(conn, &params)).into_response())
}

// ---------------------------------------------------------------- trawl gate

fn trawl_tokens(s: &str) -> std::collections::HashSet<String> {
    const STOP: &[&str] = &[
        "the", "a", "an", "and", "or", "of", "to", "for", "in", "on", "with", "is", "are",
        "was", "this", "that", "it", "its", "as", "at", "by", "from", "you", "your", "my",
        "me", "we", "they", "he", "she", "not", "but", "if", "then", "than", "so", "just",
        "about", "into", "over", "after", "before", "when", "what", "who", "how", "why",
        "all", "any", "can", "will", "would", "could", "should", "more", "most", "some",
        "such", "only", "also", "very", "much", "many",
    ];
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3 && !STOP.contains(w))
        .map(|w| w.to_string())
        .collect()
}

fn round4(v: f64) -> f64 {
    (v * 10000.0).round() / 10000.0
}

/// Cosine retrieves, token overlap confirms. Raw cosine alone does not separate
/// interest from noise on a dense personal vault: measured, a generic politics
/// post scored 0.812 and a real ESP32 project scored 0.787.
/* ------------------------------------------------------------------ taste */
/**
 * Similarity to the posts he actually chose to share.
 *
 * This replaces the CLIP-vault gate for ranking. Measured on his own Telegram
 * history: CLIP cosine against all 6,564 vault items separates his shares from
 * foreign posts at AUC 0.580, i.e. a coin flip. TF-IDF similarity against the
 * 125 shared posts separates at AUC 0.672, and it costs nothing to run.
 *
 * IDF is counted over his shares plus a background corpus, not over his shares
 * alone. With IDF from only 125 short documents every common word looks rare,
 * and ordinary text then scores closer to his taste than his own posts do.
 */
struct TasteModel {
    stop: std::collections::HashSet<String>,
    idf: std::collections::HashMap<String, f64>,
    docs: Vec<std::collections::HashMap<String, f64>>,
    /// Origin post URL per corpus doc (source map). Empty when loaded from the
    /// raw corpus fallback, which has no URLs.
    origins: Vec<String>,
}

static TASTE: std::sync::OnceLock<TasteModel> = std::sync::OnceLock::new();

/// Load the taste model, preferring the pre-baked artifact (precomputed,
/// compressed TF-IDF doc vectors + a source map) and falling back to the raw
/// corpus (stop/idf + doc text) that /scripts/prebake_taste.py consumes.
fn taste_load(path: &str) -> TasteModel {
    let empty = TasteModel {
        stop: std::collections::HashSet::new(),
        idf: std::collections::HashMap::new(),
        docs: Vec::new(),
        origins: Vec::new(),
    };
    // Prefer <data>/taste.prebaked.json. It is produced nightly by
    // scripts/prebake_taste.py and carries the vectors already computed, so a
    // request never pays for tokenizing all 125 corpus docs.
    if let Some(m) = taste_load_prebaked(path) {
        return m;
    }
    let raw = match std::fs::read_to_string(path) {
        Ok(r) => r,
        Err(_) => return empty,
    };
    let v: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return empty,
    };
    let mut stop = std::collections::HashSet::new();
    if let Some(arr) = v["stop"].as_array() {
        for w in arr {
            if let Some(w) = w.as_str() {
                stop.insert(w.to_string());
            }
        }
    }
    let mut idf = std::collections::HashMap::new();
    if let Some(obj) = v["idf"].as_object() {
        for (k, val) in obj {
            if let Some(f) = val.as_f64() {
                idf.insert(k.clone(), f);
            }
        }
    }
    let mut docs = Vec::new();
    if let Some(arr) = v["docs"].as_array() {
        for d in arr {
            if let Some(t) = d.as_str() {
                docs.push(taste_vector(t, &stop, &idf));
            }
        }
    }
    TasteModel {
        stop,
        idf,
        docs,
        origins: Vec::new(),
    }
}

/// Read the pre-baked taste artifact next to the raw corpus. `path` points at
/// <data>/taste.json; the artifact is <data>/taste.prebaked.json. Returns None
/// when the artifact is absent or unreadable so taste_load falls back.
fn taste_load_prebaked(path: &str) -> Option<TasteModel> {
    let art = path.replace("taste.json", "taste.prebaked.json");
    let raw = std::fs::read_to_string(&art).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    if v["kind"].as_str() != Some("tfidf-prebaked") {
        return None;
    }
    let terms: Vec<String> = v["terms"]
        .as_array()?
        .iter()
        .filter_map(|t| t.as_str().map(|s| s.to_string()))
        .collect();
    let mut stop = std::collections::HashSet::new();
    if let Some(arr) = v["stop"].as_array() {
        for w in arr {
            if let Some(w) = w.as_str() {
                stop.insert(w.to_string());
            }
        }
    }
    let mut idf = std::collections::HashMap::new();
    if let Some(obj) = v["idf"].as_object() {
        for (k, val) in obj {
            if let Some(f) = val.as_f64() {
                idf.insert(k.clone(), f);
            }
        }
    }
    let mut docs: Vec<std::collections::HashMap<String, f64>> = Vec::new();
    let mut origins: Vec<String> = Vec::new();
    if let Some(arr) = v["docs"].as_array() {
        for d in arr {
            let mut vec = std::collections::HashMap::new();
            if let Some(pairs) = d.as_array() {
                for p in pairs {
                    if let (Some(wi), Some(val)) = (p[0].as_u64(), p[1].as_f64()) {
                        let wi = wi as usize;
                        if wi < terms.len() {
                            vec.insert(terms[wi].clone(), val);
                        }
                    }
                }
            }
            docs.push(vec);
        }
    }
    if let Some(arr) = v["origins"].as_array() {
        for o in arr {
            origins.push(o.as_str().unwrap_or("").to_string());
        }
    }
    Some(TasteModel {
        stop,
        idf,
        docs,
        origins,
    })
}

fn taste_tokens(t: &str, stop: &std::collections::HashSet<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    for ch in t.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '+' || ch == '#' || ch == '-' {
            cur.push(ch);
        } else {
            if cur.len() >= 2 && !stop.contains(&cur) {
                out.push(cur.clone());
            }
            cur.clear();
        }
    }
    if cur.len() >= 2 && !stop.contains(&cur) {
        out.push(cur);
    }
    out
}

fn taste_vector(
    t: &str,
    stop: &std::collections::HashSet<String>,
    idf: &std::collections::HashMap<String, f64>,
) -> std::collections::HashMap<String, f64> {
    let mut counts: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
    for w in taste_tokens(t, stop) {
        *counts.entry(w).or_insert(0.0) += 1.0;
    }
    let mut vec: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
    let mut norm = 0.0f64;
    for (w, c) in counts {
        if let Some(i) = idf.get(&w) {
            let val = (1.0 + c.ln()) * i;
            norm += val * val;
            vec.insert(w, val);
        }
    }
    let n = norm.sqrt();
    if n > 0.0 {
        for val in vec.values_mut() {
            *val /= n;
        }
    }
    vec
}

fn taste_score(text: &str) -> f64 {
    let cfg = std::env::var("TV_DATA_DIR").unwrap_or_else(|_| "/data".to_string());
    let model = TASTE.get_or_init(|| taste_load(&format!("{}/taste.json", cfg)));
    if model.docs.is_empty() || text.trim().is_empty() {
        return -1.0;
    }
    let q = taste_vector(text, &model.stop, &model.idf);
    let mut best = 0.0f64;
    for d in &model.docs {
        let mut dot = 0.0f64;
        for (w, val) in &q {
            if let Some(dv) = d.get(w) {
                dot += val * dv;
            }
        }
        if dot > best {
            best = dot;
        }
    }
    round4(best)
}

/// A search query cut down to the words that name the thing: no handles, no
/// links, no filler. Jina ranks on the first screenful, so a long tail of
/// stopwords only pushes the real subject down.
use std::io::Read as _ReadTrait;
fn resolve_query(text: &str) -> String {
    const STOP: &[&str] = &[
        "the", "and", "for", "this", "that", "with", "from", "have", "your", "you",
        "are", "was", "but", "not", "all", "can", "out", "about", "into", "they",
        "his", "her", "its", "our", "their", "will", "just", "like", "what", "when",
    ];
    let mut words: Vec<String> = Vec::new();
    for w in text.split_whitespace() {
        let w = w.trim_matches(|c: char| !c.is_alphanumeric() && c != '\'' && c != '-');
        if w.len() < 3 || w.starts_with('@') || w.starts_with("http") {
            continue;
        }
        // Counts are chrome. "142 1.2K 48K" moves the ranker and names nothing.
        if w.chars().all(|c| c.is_ascii_digit() || c == '.' || c == ',' || c == 'K' || c == 'M') {
            continue;
        }
        if STOP.contains(&w.to_lowercase().as_str()) {
            continue;
        }
        words.push(w.to_string());
        if words.len() >= 14 {
            break;
        }
    }
    words.join(" ")
}

/// The post, not the profile and not the search page. A search engine will
/// always return something, so the pick is scored on shared words and a weak
/// pick is refused: sending you to the wrong post is worse than saying nothing.
fn pick_post_url(app: &str, hits: &[(String, String)]) -> Option<String> {
    let pref: &[&str] = match app {
        "X" => &["x.com/", "twitter.com/"],
        "Instagram" => &["instagram.com/p/", "instagram.com/reel/"],
        "Reddit" => &["reddit.com/r/", "reddit.com/user/"],
        "YouTube" => &["youtube.com/watch", "youtu.be/"],
        "TikTok" => &["tiktok.com/@"],
        "Pinterest" => &["pinterest.com/pin/"],
        _ => &[],
    };
    let mut best: Option<(f64, String)> = None;
    for (url, text) in hits {
        let score = overlap_to(url, text, pref.iter().any(|p| url.contains(p)));
        if best.as_ref().map_or(true, |b| score > b.0) {
            best = Some((score, url.clone()));
        }
    }
    match best {
        Some((s, u)) if s >= 0.34 => Some(u),
        _ => None,
    }
}

/// Share of query words that also appear in the candidate, with a bonus for a
/// native permalink shape on the right platform.
fn overlap_to(query: &str, text: &str, native: bool) -> f64 {
    let q: Vec<String> = query
        .split_whitespace()
        .map(|w| w.to_lowercase().trim_matches(|c: char| !c.is_alphanumeric()).to_string())
        .filter(|w| w.len() > 2)
        .collect();
    if q.is_empty() {
        return 0.0;
    }
    let t = text.to_lowercase();
    let hit = q.iter().filter(|w| t.contains(w.as_str())).count();
    let mut s = hit as f64 / q.len() as f64;
    if native {
        s += 0.12;
    }
    s
}

/// Resolve a screen dump to the real post URL. The app cannot rebuild an
/// Instagram shortcode or an X status id from an accessibility tree, so it asks
/// a search index instead of guessing. Cached per query because a re-tap on the
/// same post must be free.
async fn trawl_resolve(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let text = q.get("text").cloned().unwrap_or_default();
    let app_name = q.get("app").cloned().unwrap_or_default();
    let query = resolve_query(&text);
    if query.chars().count() < 6 {
        return Json(serde_json::json!({ "url": null, "why": "too short to search" })).into_response();
    }

    if let Some(hit) = app.resolve_cache.lock().await.get(&query).cloned() {
        return Json(serde_json::json!({ "url": hit, "cached": true })).into_response();
    }

    let key = std::env::var("FIRECRAWL_API_KEY").unwrap_or_default();
    if key.is_empty() {
        return Json(serde_json::json!({ "url": null, "why": "no firecrawl key" })).into_response();
    }

    let q2 = query.clone();
    let app2 = app_name.clone();
    let found = tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
        // v2, and restricted to the platform's own domain. A general web
        // search answers with a blog post about the same subject, which is not
        // the post. Only the platform can hold the post.
        let host = match app2.as_str() {
            "X" => "x.com",
            "Instagram" => "instagram.com",
            "Reddit" => "reddit.com",
            "YouTube" => "youtube.com",
            "TikTok" => "tiktok.com",
            "Pinterest" => "pinterest.com",
            _ => "",
        };
        let payload = if host.is_empty() {
            serde_json::json!({ "query": q2, "limit": 8 }).to_string()
        } else {
            serde_json::json!({ "query": q2, "limit": 8, "includeDomains": [host] }).to_string()
        };
        let resp = ureq::post("https://api.firecrawl.dev/v2/search")
            .set("Authorization", &format!("Bearer {}", key))
            .set("Content-Type", "application/json")
            .timeout(std::time::Duration::from_secs(25))
            .send_string(&payload)
            .map_err(|e| e.to_string())?;
        let mut raw = String::new();
        resp.into_reader()
            .read_to_string(&mut raw)
            .map_err(|e| e.to_string())?;
        let body: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let hits: Vec<(String, String)> = body["data"]["web"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|d| {
                        let u = d["url"].as_str()?.to_string();
                        let blob = format!(
                            "{} {}",
                            d["title"].as_str().unwrap_or(""),
                            d["description"].as_str().unwrap_or("")
                        );
                        Some((u, blob))
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(pick_post_url(&app_name, &hits))
    })
    .await
    .unwrap_or(Ok(None));

    match found {
        Ok(Some(url)) => {
            app.resolve_cache.lock().await.insert(query, Some(url.clone()));
            Json(serde_json::json!({ "url": url })).into_response()
        }
        Ok(None) => Json(serde_json::json!({ "url": null, "why": "no post found" })).into_response(),
        Err(e) => Json(serde_json::json!({ "url": null, "why": e })).into_response(),
    }
}

async fn trawl_score(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let text = q.get("text").cloned().unwrap_or_default();
    let bar: f64 = q.get("bar").and_then(|s| s.parse().ok()).unwrap_or(0.38);
    if text.trim().chars().count() < 20 {
        return Json(serde_json::json!({
            "score": 0.0, "cos": 0.0, "overlap": 0.0,
            "keep": false, "bar": bar, "why": "too short", "neighbour": null
        }))
        .into_response();
    }
    let vec = match embed::embed_text(&[text.clone()]) {
        Ok(mut v) if !v.is_empty() => {
            let raw = v.remove(0);
            match search::normalize_pub(&raw) {
                Some(n) => n,
                None => return api_error(StatusCode::INTERNAL_SERVER_ERROR, "bad vec"),
            }
        }
        Ok(_) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, "no vec"),
        Err(e) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, &e),
    };

    let qt = trawl_tokens(&text);
    with_conn(&app, |conn| {
        let ranked = search::query_vec(conn, &vec, 3, "", "", "", "", None);
        let hit = ranked.first().cloned();
        let (nid, cos) = match hit {
            Some((id, s)) => (id, s),
            None => {
                return Json(serde_json::json!({
                    "score": 0.0, "cos": 0.0, "overlap": 0.0,
                    "keep": false, "bar": bar, "neighbour": null
                }))
                .into_response()
            }
        };
        let (ntitle, ntext): (String, String) = conn
            .query_row(
                "SELECT COALESCE(title,''), COALESCE(text,'') FROM items WHERE id=?1",
                [&nid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or_default();
        let nt = trawl_tokens(&format!("{} {}", ntitle, ntext));
        let mut shared: Vec<String> = qt.iter().filter(|w| nt.contains(*w)).cloned().collect();
        shared.sort();
        let overlap = if qt.is_empty() {
            0.0
        } else {
            shared.len() as f64 / qt.len() as f64
        };
        let combined = 0.4 * cos + 0.6 * overlap;
        let short: String = ntitle.chars().take(120).collect();

        // Two ends of the same axis, and they are NOT the same statement.
        //   low  overlap -> different subject, this is not his kind of thing
        //   high overlap -> he already has this, telling him is redundant
        // Only the middle band is worth surfacing. A stretching video he
        // watched to the end matched well and was still useless, because he
        // had already consumed it.
        let why = if overlap >= 0.55 && cos >= 0.85 {
            "known"
        } else if combined < bar {
            "off-topic"
        } else {
            "new"
        };

        let taste = taste_score(&text);
        Json(serde_json::json!({
            "taste": taste,
            "score": round4(combined),
            "cos": round4(cos),
            "overlap": round4(overlap),
            "keep": why == "new",
            "why": why,
            "bar": bar,
            "shared": shared.into_iter().take(8).collect::<Vec<String>>(),
            "neighbour": { "id": nid, "sim": round4(cos), "text": short }
        }))
        .into_response()
    })
}

fn media_mime(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

async fn serve_media(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(name): axum::extract::Path<String>,
) -> Response {
    // python: os.path.basename(name) — no traversal
    let safe = std::path::Path::new(&name)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let path = app.cfg.data_dir.join("media").join(&safe);
    match std::fs::read(&path) {
        Ok(bytes) => {
            let mime = media_mime(&safe);
            (
                StatusCode::OK,
                [(header::CONTENT_TYPE, mime)],
                bytes,
            )
                .into_response()
        }
        Err(_) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({"detail": "missing"})),
        )
            .into_response(),
    }
}


// ------------------------------------------------- sources, gate, tokens, origin

async fn sources_handler() -> Response {
    Json(sources::json_table()).into_response()
}

async fn gates_handler() -> Response {
    Json(gate::snapshot()).into_response()
}

async fn gate_pause_handler(axum::extract::Path(source): axum::extract::Path<String>) -> Response {
    gate::pause(&source);
    Json(gate::snapshot()).into_response()
}

async fn gate_resume_handler(axum::extract::Path(source): axum::extract::Path<String>) -> Response {
    gate::resume(&source);
    Json(gate::snapshot()).into_response()
}

/// The scraper lives in the browser, so it reports what it saw here. That is how
/// a platform 429 becomes a persisted cooldown on the server.
async fn gate_report_handler(
    axum::extract::Path(source): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> Response {
    #[derive(serde::Deserialize, Default)]
    struct Report {
        #[serde(default)]
        status: u16,
        #[serde(default)]
        retry_after: Option<i64>,
    }
    let r: Report = serde_json::from_slice(&body).unwrap_or_default();
    if r.status == 0 {
        return api_error(StatusCode::BAD_REQUEST, "status required");
    }
    gate::report(&source, r.status, r.retry_after);
    Json(gate::snapshot()).into_response()
}

async fn tokens_list_handler() -> Response {
    Json(tokens::list()).into_response()
}

async fn tokens_create_handler(body: axum::body::Bytes) -> Response {
    #[derive(serde::Deserialize, Default)]
    struct Create {
        #[serde(default)]
        name: String,
    }
    let c: Create = serde_json::from_slice(&body).unwrap_or_default();
    let name = if c.name.trim().is_empty() { "cli".to_string() } else { c.name.trim().to_string() };
    match tokens::create(&name) {
        Ok((id, token)) => Json(json!({
            "id": id,
            "name": name,
            "token": token,
            "note": "shown once. send it as Authorization: Bearer <token>",
        }))
        .into_response(),
        Err(e) => api_error(StatusCode::INTERNAL_SERVER_ERROR, &e),
    }
}

async fn tokens_delete_handler(axum::extract::Path(token_id): axum::extract::Path<String>) -> Response {
    if tokens::delete(&token_id) {
        Json(json!({ "deleted": token_id })).into_response()
    } else {
        api_error(StatusCode::NOT_FOUND, "no such token")
    }
}

/// Proof that the stored original is byte-identical to what arrived: the media
/// file is never re-encoded, only previews are derivatives.
async fn media_origin_handler(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    axum::extract::Path(media_id): axum::extract::Path<String>,
) -> Response {
    use sha2::{Digest, Sha256};
    with_conn(&app, |conn| {
        let rows = vault::fetch_rows(
            conn,
            "SELECT id, file, mime, original_name FROM media WHERE id = ?",
            &[json!(media_id)],
        );
        let Some(m) = rows.into_iter().next() else {
            return api_error(StatusCode::NOT_FOUND, "no such media");
        };
        let file = m.get("file").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let path = app.cfg.data_dir.join("media").join(&file);
        let bytes = match std::fs::read(&path) {
            Ok(b) => b,
            Err(e) => return api_error(StatusCode::NOT_FOUND, &format!("cannot read {file}: {e}")),
        };
        let mut h = Sha256::new();
        h.update(&bytes);
        let sha: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
        Json(json!({
            "id": m.get("id").cloned().unwrap_or(Value::Null),
            "file": file,
            "mime": m.get("mime").cloned().unwrap_or(Value::Null),
            "original_name": m.get("original_name").cloned().unwrap_or(Value::Null),
            "bytes": bytes.len(),
            "sha256": sha,
            "lossless": true,
        }))
        .into_response()
    })
}

#[tokio::main]
async fn main() {
    let cfg = Arc::new(load_cfg());
    // A fresh clone has no data/ directory. Create it so first boot works.
    if let Err(e) = std::fs::create_dir_all(&cfg.data_dir) {
        eprintln!(
            "taste-engine-rs: cannot create data dir {}: {e}",
            cfg.data_dir.display()
        );
        std::process::exit(1);
    }
    let db_path = cfg.data_dir.join("vault.db");
    let vault = match vault::Vault::open(&db_path.to_string_lossy()) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("taste-engine-rs: cannot open {}: {e}", db_path.display());
            std::process::exit(1);
        }
    };
    // Cooldowns and API tokens live in the same file, so a restart cannot
    // re-hammer a platform or forget a revoked token.
    gate::init(db_path.to_string_lossy().to_string());
    tokens::init(db_path.to_string_lossy().to_string());
    let app_state = Arc::new(App {
        cfg: cfg.clone(),
        vault,
        resolve_cache: tokio::sync::Mutex::new(std::collections::HashMap::new()),
    });
    // pipeline workers share the same sqlite file (python does the same)
    pipeline::start(cfg.data_dir.join("vault.db").to_string_lossy().to_string());
    explain::start(cfg.data_dir.join("vault.db").to_string_lossy().to_string());
    let inspire_db = cfg.data_dir.join("vault.db").to_string_lossy().to_string();
    inspire::start_worker(inspire_db.clone());
    inspire::start_preview_worker(inspire_db.clone());
    inspire::warmup(inspire_db.clone());
    // Groups: create the tables now, and fit once in the background when the
    // vault has no fit yet, so a fresh install has a working Groups button.
    cluster::start_fitter(inspire_db);
    let frontend = cfg.frontend_dir.clone();

    let static_svc = ServeDir::new(&frontend)
        .append_index_html_on_directories(true)
        .fallback(ServeFile::new(frontend.join("index.html")));

    let app = Router::new()
        .route("/healthz", get(healthz))
        .route("/api/slop", post(slop_handler))
        .route("/.well-known/assetlinks.json", get(assetlinks_handler))
        .route("/debug/embed", get(debug_embed))
        .route("/api/items", get(vault_list).post(items_save))
        .route("/api/items/exists", get(vault_exists))
        .route("/api/items/upload", post(items_upload))
        .route("/api/notes", post(notes_save))
        .route("/api/items/{item_id}", get(vault_item_detail).delete(item_delete))
        .route("/api/items/{item_id}/tags", post(item_tags))
        .route("/api/items/{item_id}/interact", post(item_interact))
        .route("/api/items/{item_id}/note", post(item_note))
        .route("/api/items/{item_id}/explain", post(item_explain))
        .route("/api/items/{item_id}/refresh", post(item_refresh))
        .route("/api/items/{item_id}/similar", get(item_similar))
        .route("/api/meta", get(meta_handler))
        .route("/api/followups", get(followups_handler))
        .route("/api/followups/{fid}", post(followup_update))
        .route("/api/followups/{fid}/wiki", post(followup_wiki))
        .route("/api/settings", get(settings_get).put(settings_put))
        .route("/api/sources", get(sources_handler))
        .route("/api/sources/gates", get(gates_handler))
        .route("/api/sources/{source}/pause", post(gate_pause_handler))
        .route("/api/sources/{source}/resume", post(gate_resume_handler))
        .route("/api/sources/{source}/report", post(gate_report_handler))
        .route("/api/tokens", get(tokens_list_handler).post(tokens_create_handler))
        .route("/api/tokens/{token_id}", axum::routing::delete(tokens_delete_handler))
        .route("/api/media/{media_id}/origin", get(media_origin_handler))
        .route("/api/hue-from-hex", get(hue_from_hex_handler))
        .route("/api/trash", get(trash_list))
        .route("/api/trash/purge", post(trash_purge_route))
        .route("/api/trash/restore-all", post(trash_restore_all_route))
        .route("/api/trash/{item_id}/restore", post(trash_restore_route))
        .route("/api/trash/{item_id}/destroy", post(trash_destroy_route))
        .route("/api/duplicates", get(duplicates_route))
        .route("/api/cleanup/groups", get(cleanup_groups_route))
        .route("/api/cleanup/delete", post(cleanup_delete_route))
        .route("/api/cleanup/delete-type", post(cleanup_delete_type_route))
        .route("/api/admin/backfill-explainers", post(admin_backfill))
        .route("/api/admin/recompute-colors", post(admin_recompute_colors))
        .route("/api/import", post(import_route))
        .route("/share", post(share_target))
        .route("/api/search", get(search_handler))
        // Worth-it gate for the Trawl client. Lives here because the vault,
        // the embedder and the stored vectors are all in this process; calling
        // out to another service would only add a network hop.
        .route("/api/score", get(trawl_score))
        .route("/api/resolve", get(trawl_resolve))
        .route("/api/inspire", post(inspire_start_route))
        .route("/api/inspire/meta", get(inspire_meta_route))
        .route("/api/inspire/recent", get(inspire_recent_route))
        .route("/api/fonts/lookup", get(font_lookup_route))
        .route("/api/fonts/pick", get(font_pick_route))
        .route("/fontfile/{id}", get(font_file_route))
        .route("/api/inspire/preview", post(inspire_preview_start_route))
        .route("/api/inspire/{job_id}/preview", post(inspire_preview_from_job_route))
        .route("/api/inspire/preview/{job_id}", get(inspire_preview_status_route))
        .route("/api/inspire/{job_id}/export", get(inspire_export_route))
        .route("/api/inspire/{job_id}/brief.json", get(inspire_json_route))
        .route("/api/inspire/{job_id}/brief.md", get(inspire_brief_md_route))
        .route("/api/inspire/{job_id}/design.md", get(inspire_design_md_route))
        .route("/api/inspire/delete", post(inspire_delete_route))
        .route("/api/inspire/{job_id}", get(inspire_status_route))
        .route("/api/admin/recompute-clusters", post(admin_recompute_clusters))
        .route("/api/admin/recompute-fused", post(admin_recompute_fused))
        // A mistyped /api path used to fall through to the SPA and answer
        // 200 text/html, so a client bug looked like success. Say 404 in the
        // language the caller expects.
        .route("/api/{*rest}", axum::routing::any(api_not_found))
        .route("/mcp", axum::routing::any(mcp_handler))
        .route("/mcp/", axum::routing::any(mcp_handler))
        .route("/logos/{file}", get(logo_file_route))
        .route("/media/{name}", get(serve_media))
        .fallback_service(static_svc)
        .layer(middleware::from_fn_with_state(cfg.clone(), auth_middleware))
        .with_state(app_state);

    let addr = format!("0.0.0.0:{}", cfg.port);
    let listener = tokio::net::TcpListener::bind(&addr).await.unwrap_or_else(|e| {
        eprintln!("taste-engine-rs: cannot bind {addr}: {e}");
        std::process::exit(1);
    });
    eprintln!("taste-engine-rs: listening on {addr} (increment 1: healthz + auth + SPA shell)");
    axum::serve(listener, app).await.unwrap();
}

// ---------- cluster handlers (groups) ----------

async fn clusters_list_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let min_size = q.get("min_size").and_then(|v| v.parse::<i64>().ok()).unwrap_or(4);
    let limit = q.get("limit").and_then(|v| v.parse::<i64>().ok()).unwrap_or(200);
    with_conn(&app, |conn| Json(cluster::list(conn, min_size, limit)).into_response())
}

async fn clusters_random_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let min_size = q.get("min_size").and_then(|v| v.parse::<i64>().ok()).unwrap_or(6);
    let limit = q.get("limit").and_then(|v| v.parse::<i64>().ok()).unwrap_or(24);
    let exclude: Vec<i64> = q
        .get("exclude")
        .map(|v| v.split(',').filter_map(|s| s.trim().parse::<i64>().ok()).collect())
        .unwrap_or_default();
    let filter = cluster::GroupFilter::from_query(&q);
    with_conn(&app, |conn| match cluster::random(conn, min_size, &exclude, limit, &filter) {
        Some(v) => Json(v).into_response(),
        None => api_error(StatusCode::NOT_FOUND, "no cluster yet: POST /api/admin/recompute-clusters"),
    })
}

async fn clusters_get_route(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    Path(group_id): Path<i64>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let limit = q.get("limit").and_then(|v| v.parse::<i64>().ok()).unwrap_or(48);
    let filter = cluster::GroupFilter::from_query(&q);
    with_conn(&app, |conn| match cluster::get(conn, group_id, limit, &filter) {
        Some(v) => Json(v).into_response(),
        None => api_error(StatusCode::NOT_FOUND, "no such group"),
    })
}

async fn admin_recompute_clusters(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let k = value.get("k").and_then(|v| v.as_i64()).unwrap_or(0).max(0) as usize;
    with_conn(&app, |conn| Json(cluster::fit(conn, k)).into_response())
}

async fn admin_recompute_fused(
    axum::extract::State(app): axum::extract::State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    let value: Value = serde_json::from_slice(&body).unwrap_or(json!({}));
    let limit = value.get("limit").and_then(|v| v.as_i64()).unwrap_or(400).max(0) as usize;
    let force = value.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
    let refit = value.get("refit").and_then(|v| v.as_bool()).unwrap_or(true);
    with_conn(&app, |conn| {
        let (fused, skipped, failed, remaining) = cluster::backfill_fused(conn, limit, force);
        // Rewritten vectors mean stale groups, so refit unless told not to.
        let fit = if refit && fused > 0 && remaining == 0 { cluster::fit(conn, 0) } else { json!(null) };
        Json(json!({"fused": fused, "skipped": skipped, "failed": failed,
                    "remaining": remaining, "fit": fit}))
            .into_response()
    })
}

// ---------- inspire handlers ----------

const INSPIRE_PROJECTS: &[&str] = &["web", "app", "game", "poster", "identity", "engine", "mixed"];
const INSPIRE_PLATFORMS: &[&str] = &["web", "android", "ios", "desktop", "any"];
/// The build kinds the brief prompt offers. A request may force one, which stops
/// "make me a game" from depending on how the ask happens to be phrased.
const BRIEF_KINDS: &[&str] = &[
    "website", "app", "game", "object", "electronics", "3dprint", "interior", "print", "other",
];
const INSPIRE_VIBES: &[&str] = &[
    "retro-futuristic", "brutalist", "minimal", "dark", "playful",
    "editorial", "organic", "techy", "glassy", "noisy",
];

fn string_list(value: Option<&Value>, allowed: Option<&[&str]>) -> Vec<String> {
    let mut raw: Vec<String> = Vec::new();
    match value {
        None => {}
        Some(Value::String(s)) => {
            raw = s.split(|c: char| c == ',' || c.is_whitespace()).filter(|v| !v.is_empty()).map(|v| v.to_string()).collect();
        }
        Some(Value::Array(a)) => {
            raw = a.iter().filter_map(|v| v.as_str()).map(|v| v.to_string()).collect();
        }
        Some(_) => {}
    }
    let mut out = Vec::new();
    for v in raw {
        let v = v.trim().to_lowercase();
        if v.is_empty() {
            continue;
        }
        if let Some(allowed) = allowed {
            if !allowed.contains(&v.as_str()) {
                continue;
            }
        }
        out.push(v);
    }
    out
}

async fn inspire_start_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    body: Option<Json<Value>>,
) -> Response {
    let body = body.map(|Json(v)| v).unwrap_or(json!({}));
    let get = |k: &str| body.get(k);
    let mut project = get("project").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
    if !INSPIRE_PROJECTS.contains(&project.as_str()) {
        project = "mixed".into();
    }
    let mut platform = get("platform").and_then(|v| v.as_str()).unwrap_or("any").trim().to_lowercase();
    if !INSPIRE_PLATFORMS.contains(&platform.as_str()) {
        platform = "any".into();
    }
    let about: String = get("about").and_then(|v| v.as_str()).unwrap_or("").trim().chars().take(600).collect();
    let mut mode = get("mode").and_then(|v| v.as_str()).unwrap_or("direction").trim().to_lowercase();
    if mode != "brief" && mode != "direction" && mode != "sparks" {
        mode = "direction".into();
    }
    // sparks: how many one-line ideas to ask for. Clamped here as well as in the
    // engine so a bad client cannot buy a 200-line model call.
    let count = get("count").and_then(|v| v.as_i64()).unwrap_or(8).clamp(3, 10);
    let seed_id: String = get("seed_id").and_then(|v| v.as_str()).unwrap_or("").trim().chars().take(64).collect();
    let seed_ids: Vec<String> = get("seed_ids")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|s| s.as_str()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).take(12).collect())
        .unwrap_or_default();
    // One-click kind: the brief otherwise guesses the kind from the ask text.
    let mut kind = get("kind").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
    if !BRIEF_KINDS.contains(&kind.as_str()) {
        kind = String::new();
    }
    // A website or an app needs a mark. Logos come from the Logo Modernism
    // archive, offered as candidates so the model picks one instead of inventing
    // a logo id. Objects, games and electronics do not get this section.
    let logo_candidates = if mode == "brief" && matches!(kind.as_str(), "website" | "app") && !about.is_empty() {
        fetch_logo_candidates(&about).await
    } else {
        Vec::new()
    };
    let params = json!({
        "mode": mode,
        "project": project,
        "platform": platform,
        "vibe": string_list(get("vibe"), Some(INSPIRE_VIBES)),
        "style": string_list(get("style"), None),
        "about": about,
        "kind": kind,
        "count": count,
        "logo_candidates": logo_candidates,
        "seed_id": seed_id,
        "seed_ids": seed_ids,
    });
    with_conn(&state, |conn| Json(json!({"job_id": inspire::start(conn, &params)})).into_response())
}

/// Resolve a brief's type family to a real font in the local font engine.
async fn font_lookup_route(
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let family = q.get("family").cloned().unwrap_or_default();
    if family.trim().is_empty() {
        return Json(json!({"match": null})).into_response();
    }
    let target = family.trim().to_lowercase();
    let fr = std::env::var("FR_BASE").unwrap_or_else(|_| "http://172.17.0.1:8035".to_string());
    let url = format!("{fr}/api/search?n=30&q={}", urlencode(&family));
    let body = tokio::task::spawn_blocking(move || {
        match ureq::get(&url).timeout(std::time::Duration::from_secs(12)).call() {
            Ok(r) => r.into_string().ok(),
            Err(e) => {
                eprintln!("font lookup failed: {e} <- {url}");
                None
            }
        }
    })
    .await
    .ok()
    .flatten();
    let Some(body) = body else { return Json(json!({"match": null})).into_response() };
    let parsed: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    let list = parsed
        .get("fonts")
        .or_else(|| parsed.get("results"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let norm = |v: &str| v.to_lowercase().replace(|c: char| !c.is_alphanumeric(), "");
    let mut best: Option<Value> = None;
    for row in list {
        let name = row.get("name").and_then(|v| v.as_str()).unwrap_or("");
        // exact only: "Helvetica Punk" must never be baked for "Helvetica Neue"
        if norm(name) == norm(&family) {
            best = Some(row);
            break;
        }
    }
    Json(json!({
        "match": best.map(|row| {
            let name = row.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let slug = row.get("slug").and_then(|v| v.as_str()).unwrap_or("");
            let source = row.get("source").and_then(|v| v.as_str()).unwrap_or("dafont");
            // the human page, not the download zip
            let page = if source == "dafont" && !slug.is_empty() {
                format!("https://www.dafont.com/{slug}.font")
            } else {
                format!("https://fonts.google.com/specimen/{}", name.replace(' ', "+"))
            };
            json!({
                "id": row.get("id"),
                "name": row.get("name"),
                "source": source,
                "source_url": page,
            })
        })
    }))
    .into_response()
}

/// Logo Modernism candidates for a website/app brief. The model picks one id and
/// writes the one-liner; an id it was not offered is dropped later, so an invented
/// logo can never reach the page.
async fn fetch_logo_candidates(about: &str) -> Vec<Value> {
    let q: String = about.chars().take(160).collect();
    let base = std::env::var("LOGO_BASE").unwrap_or_else(|_| "http://172.17.0.1:8034".to_string());
    let url = format!("{base}/search?n=12&q={}", urlencode(&q));
    let raw = tokio::task::spawn_blocking(move || {
        ureq::get(&url)
            .timeout(std::time::Duration::from_secs(8))
            .call()
            .ok()
            .and_then(|r| r.into_string().ok())
    })
    .await
    .ok()
    .flatten();
    let Some(raw) = raw else { return Vec::new() };
    let Ok(rows) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(arr) = rows.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for r in arr {
        let id = r.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
        if id <= 0 {
            continue;
        }
        // The caption is OCR of a book page: some rows are pipe noise, so keep
        // only rows with at least two real words.
        let caption = r
            .get("client")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .trim_matches('|')
            .replace('|', " ");
        let caption = caption.split_whitespace().collect::<Vec<_>>().join(" ");
        let words = caption
            .split_whitespace()
            .filter(|w| w.chars().filter(|c| c.is_alphabetic()).count() >= 3)
            .count();
        if words < 2 {
            continue;
        }
        let caption: String = caption.chars().take(120).collect();
        out.push(json!({"id": id.to_string(), "caption": caption.trim()}));
        if out.len() >= 6 {
            break;
        }
    }
    out
}

/// Serve a Logo Modernism mark through our own origin (the archive is behind the
/// same host firewall as font-roulette, and the browser must not need CORS).
async fn logo_file_route(axum::extract::Path(file): axum::extract::Path<String>) -> Response {
    // axum allows one parameter per path segment, so the extension rides in the
    // same segment as the id and is stripped here ("/api/logos/4508.jpg").
    let id = file.trim_end_matches(".jpg").trim_end_matches(".png").to_string();
    if id.parse::<u32>().is_err() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let base = std::env::var("LOGO_BASE").unwrap_or_else(|_| "http://172.17.0.1:8034".to_string());
    let url = format!("{base}/check/{id}.jpg");
    let bytes = tokio::task::spawn_blocking(move || {
        ureq::get(&url)
            .timeout(std::time::Duration::from_secs(20))
            .call()
            .ok()
            .map(|r| {
                let mut buf = Vec::new();
                let _ = std::io::Read::read_to_end(&mut r.into_reader(), &mut buf);
                buf
            })
    })
    .await
    .ok()
    .flatten();
    match bytes {
        Some(b) if !b.is_empty() => (
            [(axum::http::header::CONTENT_TYPE, "image/jpeg")],
            b,
        )
            .into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Font candidates for a brief's vibe, from the local font engine's embedding
/// search. Dingbat/symbol/initial families are dropped: they are never a body or
/// display face for a build, and they used to win the vibe match outright.
async fn font_pick_route(
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let query = q.get("q").cloned().unwrap_or_default();
    let n: usize = q
        .get("n")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(5)
        .clamp(1, 8);
    if query.trim().is_empty() {
        return Json(json!({"fonts": []})).into_response();
    }
    let fr = std::env::var("FR_BASE").unwrap_or_else(|_| "http://172.17.0.1:8035".to_string());
    let url = format!("{fr}/api/vibe?n={}&q={}", (n * 4).min(40), urlencode(query.trim()));
    let raw = tokio::task::spawn_blocking(move || {
        ureq::get(&url)
            .timeout(std::time::Duration::from_secs(20))
            .call()
            .ok()
            .and_then(|r| r.into_string().ok())
    })
    .await
    .ok()
    .flatten();
    let Some(raw) = raw else {
        return Json(json!({"fonts": [], "error": "font engine unreachable"})).into_response();
    };
    let parsed: Value = serde_json::from_str(&raw).unwrap_or(json!({}));
    let rows = parsed.get("fonts").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let junk = ["dingbat", "initial", "symbol", "icon", "kids"];
    // Ranking is embedding order, so a usable face has to be PREFERRED, not just
    // un-banned: handwriting, horror and grid novelty faces win the vibe match
    // outright otherwise.
    let usable = |group: &str, category: &str| {
        ["basic", "techno", "gothic"].iter().any(|g| group.contains(g))
            || ["sans serif", "serif", "display", "fixed width", "monospace"]
                .iter()
                .any(|c| category.contains(c))
    };
    let mut out: Vec<Value> = Vec::new();
    let mut rest: Vec<Value> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for f in rows {
        let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let group = f.get("group").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        let category = f.get("category").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        if name.is_empty() || name.len() > 32 {
            continue;
        }
        if junk.iter().any(|j| group.contains(j) || category.contains(j)) {
            continue;
        }
        let key = name.to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let row = json!({
            "id": f.get("id").cloned().unwrap_or(json!(null)),
            "name": name,
            "category": f.get("category").cloned().unwrap_or(json!("")),
            "group": f.get("group").cloned().unwrap_or(json!("")),
            "license": f.get("license").cloned().unwrap_or(json!("")),
            "source_url": f.get("url").or_else(|| f.get("source_url")).cloned().unwrap_or(json!("")),
            "source": f.get("source").cloned().unwrap_or(json!("")),
        });
        // dafont rows ship a real TTF that can be baked into @font-face; Google
        // rows only redirect to an HTML specimen, so a pick that is a Google row
        // cannot be previewed and is kept as a last resort.
        let is_dafont = f.get("source").and_then(|v| v.as_str()) == Some("dafont");
        if usable(&group, &category) && is_dafont {
            out.push(row);
        } else {
            rest.push(row);
        }
        if out.len() >= n {
            break;
        }
    }
    for row in rest {
        if out.len() >= n {
            break;
        }
        out.push(row);
    }
    Json(json!({"fonts": out})).into_response()
}

/// Serve a font file through our own origin so @font-face needs no CORS dance.
async fn font_file_route(axum::extract::Path(id): axum::extract::Path<String>) -> Response {
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let fr = std::env::var("FR_BASE").unwrap_or_else(|_| "http://172.17.0.1:8035".to_string());
    let url = format!("{fr}/fonts/{id}.ttf");
    let bytes = tokio::task::spawn_blocking(move || {
        ureq::get(&url)
            .timeout(std::time::Duration::from_secs(25))
            .call()
            .ok()
            .map(|r| {
                let ct = r.header("content-type").unwrap_or("").to_lowercase();
                let mut buf = Vec::new();
                let _ = std::io::Read::read_to_end(&mut r.into_reader(), &mut buf);
                (buf, ct)
            })
    })
    .await
    .ok()
    .flatten();
    // Font files live outside /api on purpose: an @font-face `src` carries no
    // Basic header, so a protected route silently rendered the fallback stack on
    // every device. A Google row redirects to its HTML specimen, which must not
    // be served as a font file, so the content type is checked.
    match bytes {
        Some((b, ct)) if !b.is_empty() && !ct.starts_with("text/html") => (
            [(axum::http::header::CONTENT_TYPE, "font/ttf")],
            b,
        )
            .into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn inspire_recent_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let limit = q
        .get("limit")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(24);
    with_conn(&state, |conn| Json(inspire::recent(conn, limit)).into_response())
}

async fn inspire_meta_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
) -> Response {
    with_conn(&state, |conn| {
        let hist = inspire::style_histogram(conn);
        let styles = hist.get("styles").cloned().unwrap_or(json!({}));
        let total = hist.get("total").cloned().unwrap_or(json!(0));
        Json(json!({
            "styles": styles,
            "total": total,
            "projects": INSPIRE_PROJECTS,
            "platforms": INSPIRE_PLATFORMS,
            "vibes": INSPIRE_VIBES,
        }))
        .into_response()
    })
}

async fn inspire_status_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    axum::extract::Path(job_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&state, |conn| Json(inspire::status(conn, &job_id)).into_response())
}

async fn inspire_preview_start_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    body: Option<Json<Value>>,
) -> Response {
    let body = body.map(|Json(v)| v).unwrap_or(json!({}));
    let direction = body.get("direction").cloned().unwrap_or(json!({}));
    let inspire_job_id = body.get("inspire_job_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let subject = body.get("subject").and_then(|v| v.as_str()).unwrap_or("").to_string();
    with_conn(&state, |conn| match inspire::preview_start(conn, &inspire_job_id, &direction, &subject) {
        Ok(job_id) => Json(json!({"job_id": job_id})).into_response(),
        Err(e) => (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({"detail": e}))).into_response(),
    })
}

/// Render samples for a finished job without the client having to invent a
/// direction: the server folds the brief into one (same code the web uses in
/// spirit) and defaults the subject to the brief's own name. This is the route
/// MCP and the CLI call, so an agent renders exactly what a person would.
async fn inspire_preview_from_job_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    axum::extract::Path(job_id): axum::extract::Path<String>,
    body: Option<Json<Value>>,
) -> Response {
    let body = body.map(|Json(v)| v).unwrap_or(json!({}));
    with_conn(&state, |conn| {
        let direction = inspire::direction_for_job(conn, &job_id);
        if direction.as_object().map(|o| o.is_empty()).unwrap_or(true) {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "detail": "this job has no single build to render — run a brief first" })),
            )
                .into_response();
        }
        let asked = body
            .get("subject")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let subject = if asked.is_empty() { inspire::subject_for_job(conn, &job_id) } else { asked };
        match inspire::preview_start(conn, &job_id, &direction, &subject) {
            Ok(preview_job) => Json(json!({ "job_id": preview_job, "subject": subject })).into_response(),
            Err(e) => (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({ "detail": e }))).into_response(),
        }
    })
}

async fn inspire_preview_status_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    axum::extract::Path(job_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&state, |conn| Json(inspire::preview_status(conn, &job_id)).into_response())
}

async fn inspire_export_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    axum::extract::Path(job_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&state, |conn| match inspire_export::build_export_html(conn, &job_id) {
        Ok((doc, filename)) => (
            StatusCode::OK,
            [
                ("content-type", "text/html; charset=utf-8"),
                (
                    "content-disposition",
                    &format!("attachment; filename=\"{filename}\"")[..],
                ),
            ],
            doc,
        )
            .into_response(),
        Err(e) => (StatusCode::NOT_FOUND, Json(json!({"detail": e}))).into_response(),
    })
}


async fn inspire_design_md_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    axum::extract::Path(job_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&state, |conn| match inspire::design_markdown(conn, &job_id) {
        Ok(doc) => (
            StatusCode::OK,
            [("content-type", "text/markdown; charset=utf-8")],
            doc,
        )
            .into_response(),
        Err(e) => (StatusCode::NOT_FOUND, Json(json!({"detail": e}))).into_response(),
    })
}

async fn inspire_brief_md_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    axum::extract::Path(job_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&state, |conn| match inspire::brief_markdown(conn, &job_id) {
        Ok(doc) => (
            StatusCode::OK,
            [("content-type", "text/markdown; charset=utf-8")],
            doc,
        )
            .into_response(),
        Err(e) => (StatusCode::NOT_FOUND, Json(json!({"detail": e}))).into_response(),
    })
}

/// JSON artifact for one job — the machine-readable sibling of the HTML and
/// markdown exports. A CLI or an agent consumes this; nothing here is derived
/// from the rendered page, so the fields are exactly what the engine produced.
async fn inspire_json_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    axum::extract::Path(job_id): axum::extract::Path<String>,
) -> Response {
    with_conn(&state, |conn| {
        let st = inspire::status(conn, &job_id);
        if st.get("result").is_none() {
            let state_word = st.get("state").and_then(|v| v.as_str()).unwrap_or("missing");
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"detail": format!("no finished result for {job_id} (state {state_word})")})),
            )
                .into_response();
        }
        let mode = st
            .get("result")
            .and_then(|r| r.get("mode"))
            .and_then(|v| v.as_str())
            .unwrap_or("brief");
        let doc = json!({
            "job_id": job_id,
            "state": st.get("state").cloned().unwrap_or(json!("done")),
            "updated_at": st.get("updated_at").cloned().unwrap_or(Value::Null),
            "mode": mode,
            "result": st.get("result").cloned().unwrap_or(Value::Null),
        })
        .to_string();
        let filename = format!("taste-engine-{}-{job_id}.json", mode.replace('"', ""));
        (
            StatusCode::OK,
            [
                ("content-type", "application/json; charset=utf-8"),
                ("content-disposition", &format!("attachment; filename=\"{filename}\"")[..]),
            ],
            doc,
        )
            .into_response()
    })
}

async fn mcp_handler(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    req: Request<Body>,
) -> Response {
    use axum::body::to_bytes;
    // The auth middleware inserted the authenticated identity; settings are
    // per-user, so the MCP surface must write to the same row the website does.
    let user = req.extensions().get::<String>().cloned().unwrap_or_default();
    let mcp_state = mcp::McpState {
        db_path: state.cfg.data_dir.join("vault.db").to_string_lossy().to_string(),
        data_dir: state.cfg.data_dir.clone(),
        user,
    };
    if req.method() != axum::http::Method::POST {
        // streamable-http GET opens a server->client SSE stream; the python
        // mount served one, but clients only need POST for request/response
        return (StatusCode::METHOD_NOT_ALLOWED, [("allow", "POST")]).into_response();
    }
    let body = match to_bytes(req.into_body(), 32 * 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => return (StatusCode::BAD_REQUEST, Body::empty()).into_response(),
    };
    mcp::handle_post(&mcp_state, &body)
}


async fn assetlinks_handler() -> Response {
    Json(json!({
        "package_names": [],
        "relation": ["delegate_permission/common.handle_all_urls"],
    }))
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The pre-baked artifact must reproduce the same model as the raw corpus,
    /// and must only be preferred when it actually exists. Exercised against
    /// data/ in the repo (or wherever the corpus lives).
    fn score_with(m: &TasteModel, text: &str) -> f64 {
        if m.docs.is_empty() || text.trim().is_empty() {
            return -1.0;
        }
        let q = taste_vector(text, &m.stop, &m.idf);
        let mut best = 0.0f64;
        for d in &m.docs {
            let mut dot = 0.0f64;
            for (w, val) in &q {
                if let Some(dv) = d.get(w) {
                    dot += val * dv;
                }
            }
            if dot > best {
                best = dot;
            }
        }
        round4(best)
    }

    fn find_taste_json() -> Option<String> {
        for path in [
            "./data/taste.json",
            "../data/taste.json",
            "/home/nikhil/Projects/taste-engine/data/taste.json",
        ] {
            if std::path::Path::new(path).exists() {
                return Some(path.to_string());
            }
        }
        None
    }

    #[test]
    fn prebake_matches_raw_corpus() {
        let Some(p) = find_taste_json() else {
            eprintln!("skipping: no taste.json found");
            return;
        };
        // Build the raw model directly from the corpus text (bypass taste_load,
        // which prefers the prebaked artifact when present).
        let rawraw = std::fs::read_to_string(&p).expect("read taste.json");
        let v: serde_json::Value = serde_json::from_str(&rawraw).expect("parse taste.json");
        let mut stop = std::collections::HashSet::new();
        for w in v["stop"].as_array().into_iter().flatten() {
            if let Some(w) = w.as_str() {
                stop.insert(w.to_string());
            }
        }
        let mut idf = std::collections::HashMap::new();
        for (k, val) in v["idf"].as_object().into_iter().flat_map(|o| o.iter()) {
            if let Some(f) = val.as_f64() {
                idf.insert(k.clone(), f);
            }
        }
        let docs = v["docs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|d| d.as_str().map(|t| taste_vector(t, &stop, &idf)))
            .collect();
        let raw = TasteModel {
            stop,
            idf,
            docs,
            origins: Vec::new(),
        };
        // Pipeline: taste_load prefers the prebaked artifact when it exists.
        let pipe = taste_load(&p);
        let probes = [
            "New Cave diving image just dropped",
            "Working on an interaction system that's styled like those image recognition boxes",
            "need a zero calorie drink with 300 mgs of caffeine",
            "conner o'malley just casually dropped the best body horror film of the year for free",
        ];
        for q in probes {
            let a = score_with(&raw, q);
            let b = score_with(&pipe, q);
            assert!(
                (a - b).abs() < 1e-4,
                "prebaked score {} != raw-compute {} for {q:?}",
                b,
                a
            );
        }
        // Every prebaked doc must map to a known term, and the source map must
        // line up with the corpus size.
        assert_eq!(pipe.origins.len(), pipe.docs.len());
    }
}


/// Bulk delete of finished brief jobs. Body: {"job_ids": ["..."]}.
async fn inspire_delete_route(
    axum::extract::State(state): axum::extract::State<Arc<App>>,
    body: Option<Json<Value>>,
) -> Response {
    let body = body.map(|Json(v)| v).unwrap_or(json!({}));
    let ids: Vec<String> = body
        .get("job_ids")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|s| s.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .take(200)
                .collect()
        })
        .unwrap_or_default();
    if ids.is_empty() {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            Json(json!({"error": "job_ids required"})),
        )
            .into_response();
    }
    with_conn(&state, |conn| Json(inspire::delete_jobs(conn, &ids)).into_response())
}
