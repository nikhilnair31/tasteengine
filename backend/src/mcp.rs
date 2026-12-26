//! MCP server over streamable HTTP — port of mcp_server.py.
//!
//! Implements the JSON-RPC 2.0 surface MCP clients use: `initialize`,
//! `notifications/initialized`, `tools/list`, `tools/call`, `ping`.
//! POST /mcp with an optional Mcp-Session-Id; responses are JSON
//! (the streamable-http spec allows application/json for non-streaming
//! responses). Every tool shares the same code path as the HTTP routes.


use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use rusqlite::Connection;
use serde_json::{json, Value};

use crate::context;
use crate::explain;
use crate::inspire;
use crate::maintain;
use crate::slop;
use crate::vault;
use crate::write;

pub struct McpState {
    pub db_path: String,
    pub data_dir: std::path::PathBuf,
    /// Authenticated identity from the HTTP layer; settings are per-user, so this
    /// must be the same name the website writes.
    pub user: String,
}

fn tool_defs() -> Value {
    json!({
        "tools": [
            {"name": "save_url", "description": "Save a post/link into the vault. Text and media get extracted, embedded (CLIP), color-profiled, and an explainer is generated in the background.", "inputSchema": {"type": "object", "properties": {"url": {"type": "string"}, "title": {"type": "string", "default": ""}, "note": {"type": "string", "default": ""}, "tags": {"type": "array", "items": {"type": "string"}}, "image_urls": {"type": "array", "items": {"type": "string"}}}, "required": ["url"]}},
            {"name": "save_text", "description": "Save a text snippet or note into the vault. It joins the same vector space as the images, so it shows up in vibe searches.", "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}, "title": {"type": "string", "default": ""}, "source": {"type": "string", "default": "note"}, "tags": {"type": "array", "items": {"type": "string"}}}, "required": ["text"]}},
            {"name": "search_vault", "description": "Search the vault by theme, style, vibe, subject, or color word. Same engine as the website: keyword matches first (exact + stemmed), then CLIP visual similarity over media items.", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "limit": {"type": "integer", "default": 12}, "kind": {"type": "string", "default": ""}, "source": {"type": "string", "default": ""}, "hue": {"type": "string", "default": ""}, "tag": {"type": "string", "default": ""}}, "required": ["query"]}},
            {"name": "retrieve_vault_context", "description": "Collect deduplicated vault context for a conversation. Use query for a topic or goal. Use seed_ids for selected saved items. Results include source URLs, superscript citation markers, saved text, palettes, tags, explainers, outbound links, and similarity provenance. This tool does not call a model.", "inputSchema": {"type": "object", "properties": {"query": {"type": "string", "default": ""}, "seed_ids": {"type": "array", "items": {"type": "string"}}, "limit": {"type": "integer", "default": 12}}}},
            {"name": "get_vault_images", "description": "Return saved image previews and image blocks for selected vault items. Use this when visual inspection will improve the answer. The result includes compact metadata followed by image content when files exist.", "inputSchema": {"type": "object", "properties": {"item_ids": {"type": "array", "items": {"type": "string"}}, "limit": {"type": "integer", "default": 8}}, "required": ["item_ids"]}},
            {"name": "browse_vault", "description": "Search the vault and render ALL matches as one numbered contact-sheet image, like a Pinterest search wall — one glance instead of N image round-trips. The result carries the sheet image plus a numbered legend (n, title, kind, hue, similarity). To inspect any tile closer, call get_vault_images with that tile's item_id.", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}, "limit": {"type": "integer", "default": 36}, "kind": {"type": "string", "default": ""}, "source": {"type": "string", "default": ""}, "hue": {"type": "string", "default": ""}, "tag": {"type": "string", "default": ""}}, "required": ["query"]}},
            {"name": "similar_items", "description": "Find visually/thematically similar items to a saved item (by id).", "inputSchema": {"type": "object", "properties": {"item_id": {"type": "string"}, "limit": {"type": "integer", "default": 10}}, "required": ["item_id"]}},
            {"name": "get_item", "description": "Full detail for one item: media, colors, tags, explainer text.", "inputSchema": {"type": "object", "properties": {"item_id": {"type": "string"}}, "required": ["item_id"]}},
            {"name": "explain_item", "description": "Queue a verbose explainer. Default returns immediately with status. Pass wait_seconds > 0 to block until done (max 300).", "inputSchema": {"type": "object", "properties": {"item_id": {"type": "string"}, "wait_seconds": {"type": "integer", "default": 0}}, "required": ["item_id"]}},
            {"name": "vault_meta", "description": "Counts by source, platform, hue, tag, kind. Good for 'what do I have'.", "inputSchema": {"type": "object", "properties": {}}},
            {"name": "list_followups", "description": "List follow-up actions extracted from saved posts. Shopping rows include product links from Amazon, Alibaba, AliExpress, Temu, Seeed Studio, and other online stores.", "inputSchema": {"type": "object", "properties": {"status": {"type": "string", "default": "open"}, "kind": {"type": "string", "default": ""}, "limit": {"type": "integer", "default": 50}}}},
            {"name": "import_bookmarks", "description": "Bulk import bookmarks from the same CSV/JSON importer the website uses. Pass the file text as content; filename only picks the format.", "inputSchema": {"type": "object", "properties": {"content": {"type": "string"}, "filename": {"type": "string", "default": "import.csv"}}, "required": ["content"]}},
            {"name": "delete_item", "description": "Delete an item and its media files.", "inputSchema": {"type": "object", "properties": {"item_id": {"type": "string"}}, "required": ["item_id"]}},
            {"name": "inspire", "description": "Start a design-DIRECTION job (palette, typography, one material system, optional renders). Use brief instead when the user wants something to BUILD. Pass seed_ids to build the direction around specific saved posts. Default returns {job_id} immediately — poll inspire_status. Pass wait_seconds > 0 to block.", "inputSchema": {"type": "object", "properties": {"project": {"type": "string", "default": "mixed"}, "platform": {"type": "string", "default": "any"}, "vibe": {"type": "string", "default": ""}, "style": {"type": "string", "default": ""}, "about": {"type": "string", "default": ""}, "seed_ids": {"type": "array", "items": {"type": "string"}}, "wait_seconds": {"type": "integer", "default": 0}}}},
            {"name": "inspire_status", "description": "Check a running inspire job. Returns state + result when done.", "inputSchema": {"type": "object", "properties": {"job_id": {"type": "string"}}, "required": ["job_id"]}},
            {"name": "inspire_styles", "description": "Counts of every visual style family across the vault (gradients, typography, poster, pixel, dither, ...) with one exemplar item each.", "inputSchema": {"type": "object", "properties": {}}},
            {"name": "brief", "description": "BUILD BRIEF from the saved taste vault. Returns ONE concrete thing to make, grounded in saved refs: kind (website/app/game/object/electronics/3dprint/interior/print/other), themes, palette hexes, type stack, parts, build steps, what to steal, and a ready build_prompt to hand to an agent. Use this for \"what should I build\", \"give me an idea\", \"fonts and palette for X\", \"gameplay idea\", \"3D print idea\". Leave about empty to get an invented suggestion. Default returns {job_id} — poll brief_status.", "inputSchema": {"type": "object", "properties": {"about": {"type": "string", "default": ""}, "seed_ids": {"type": "array", "items": {"type": "string"}}, "wait_seconds": {"type": "integer", "default": 0}}}},
            {"name": "brief_status", "description": "Check a running build-brief job. Returns state plus the brief when done. The result carries a ready build_prompt and the reference items.", "inputSchema": {"type": "object", "properties": {"job_id": {"type": "string"}}, "required": ["job_id"]}},
            {"name": "set_followup_status", "description": "Mark a follow-up open, done or dismissed.", "inputSchema": {"type": "object", "properties": {"followup_id": {"type": "string"}, "status": {"type": "string"}}, "required": ["followup_id", "status"]}},
            {"name": "attach_note", "description": "Set or replace the free-text note on a saved item.", "inputSchema": {"type": "object", "properties": {"item_id": {"type": "string"}, "note": {"type": "string"}}, "required": ["item_id", "note"]}},
            {"name": "set_tags", "description": "Replace an item's tags (lowercased, max 12).", "inputSchema": {"type": "object", "properties": {"item_id": {"type": "string"}, "tags": {"type": "array", "items": {"type": "string"}}}, "required": ["item_id"]}},
            {"name": "trash_restore", "description": "Restore one trashed item.", "inputSchema": {"type": "object", "properties": {"item_id": {"type": "string"}}, "required": ["item_id"]}},
            {"name": "trash_destroy", "description": "Permanently delete one trashed item and its media. Irreversible.", "inputSchema": {"type": "object", "properties": {"item_id": {"type": "string"}}, "required": ["item_id"]}},
            {"name": "cleanup_delete", "description": "Delete a selection from cleanup: moves the given item ids to trash, keeping group leaders. Max 200 ids.", "inputSchema": {"type": "object", "properties": {"ids": {"type": "array", "items": {"type": "string"}}}, "required": ["ids"]}},
            {"name": "slop_score", "description": "Score a page's markup for AI-made design tells. Returns 0-100 (lower is better), a band, and every fired rule by name.", "inputSchema": {"type": "object", "properties": {"html": {"type": "string"}}, "required": ["html"]}},
            {"name": "sparks", "description": "SPARKS from the saved taste vault: 6-10 one-line build ideas off the same references, each with a name, one line of what to make, one line of why it fits, and its ref ids. No palette, no fonts, no steps — a scan sheet. Use this when the user wants a spread of ideas instead of one build. Pass seed_ids to anchor the spread on saved posts. Default returns {job_id} — poll brief_status (the job id works there and in export_brief).", "inputSchema": {"type": "object", "properties": {"about": {"type": "string", "default": ""}, "seed_ids": {"type": "array", "items": {"type": "string"}}, "count": {"type": "integer", "default": 8}, "wait_seconds": {"type": "integer", "default": 0}}}},
            {"name": "export_brief", "description": "Export one finished job. format=json (default) returns the machine-readable artifact {job_id, state, updated_at, mode, result}; format=md returns the markdown brief; format=html returns the self-contained export page as text. Works for brief, sparks and direction jobs.", "inputSchema": {"type": "object", "properties": {"job_id": {"type": "string"}, "format": {"type": "string", "enum": ["json", "md", "html"], "default": "json"}}, "required": ["job_id"]}},
            {"name": "preview", "description": "Render preview samples (1-5 images, quality low/medium/high) of a finished brief or direction job. The server folds the job's own brief into a render direction, so no direction JSON is needed; pass subject only to override what is in frame. Default returns {job_id} — poll preview_status, whose result.images lists the rendered files.", "inputSchema": {"type": "object", "properties": {"job_id": {"type": "string"}, "subject": {"type": "string", "default": ""}, "count": {"type": "integer", "default": 2}, "quality": {"type": "string", "enum": ["low", "medium", "high"], "default": "medium"}, "wait_seconds": {"type": "integer", "default": 0}}, "required": ["job_id"]}},
            {"name": "preview_status", "description": "Check a render job. On done, result.images lists the rendered image files with their URLs.", "inputSchema": {"type": "object", "properties": {"job_id": {"type": "string"}, "wait_seconds": {"type": "integer", "default": 0}}, "required": ["job_id"]}},
            {"name": "delete_briefs", "description": "Delete finished briefs or spark sheets from the Inspire gallery. Takes job_ids[] (max 200). A job the worker still holds (queued / working) is skipped and reported, its preview runs go with it. Returns {deleted, skipped}.", "inputSchema": {"type": "object", "properties": {"job_ids": {"type": "array", "items": {"type": "string"}}}, "required": ["job_ids"]}},
            {"name": "delete_items", "description": "Bulk delete: move up to 200 saved items to trash in one call. Recoverable — trashed items can be restored with trash_restore.", "inputSchema": {"type": "object", "properties": {"ids": {"type": "array", "items": {"type": "string"}}}, "required": ["ids"]}},
            {"name": "get_settings", "description": "Read the vault's per-user UI settings (grid size, theme, panel state and the rest).", "inputSchema": {"type": "object", "properties": {}}},
            {"name": "set_settings", "description": "Replace the vault's per-user UI settings with the given object. Pass the whole object: this is a replace, not a merge.", "inputSchema": {"type": "object", "properties": {"settings": {"type": "object"}}, "required": ["settings"]}},
            {"name": "pause_source", "description": "Pause pulling one source (x, instagram, pinterest, reddit, ...). Ingest gates for other sources are untouched. Returns the gate table.", "inputSchema": {"type": "object", "properties": {"source": {"type": "string"}}, "required": ["source"]}},
            {"name": "resume_source", "description": "Resume pulling one source. Returns the gate table.", "inputSchema": {"type": "object", "properties": {"source": {"type": "string"}}, "required": ["source"]}}
        ]
    })
}

fn tool_text(payload: &Value) -> Value {
    json!({
        "content": [{"type": "text", "text": payload.to_string()}],
        "structuredContent": payload,
    })
}

fn tool_text_plain(text: &str) -> Value {
    json!({"content": [{"type": "text", "text": text}]})
}

fn tool_error(text: &str) -> Value {
    json!({"isError": true, "content": [{"type": "text", "text": text}]})
}

fn insplit(value: &str) -> Vec<String> {
    value
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|v| !v.is_empty())
        .map(|v| v.to_string())
        .collect()
}

/// Seed ids from a tool call, capped at the same 12 the REST route accepts so an
/// agent cannot spend a bigger sampling budget than a browser can.
fn seed_ids_arg(args: &Value) -> Vec<String> {
    args.get("seed_ids")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|s| s.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .take(12)
                .collect()
        })
        .unwrap_or_default()
}

/// Return a job id at once, or block until the job finishes. Every job tool has
/// the same contract, so the wait lives in one place.
fn await_job(conn: &Connection, job_id: &str, wait_seconds: i64, status_tool: &str) -> Value {
    if wait_seconds <= 0 {
        return tool_text(&json!({
            "job_id": job_id,
            "state": "queued",
            "hint": format!("poll {status_tool}(job_id)"),
        }));
    }
    let deadline = std::time::Instant::now()
        + std::time::Duration::from_secs(wait_seconds.clamp(30, 480) as u64);
    loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let st = inspire::status(conn, job_id);
        let st_state = st.get("state").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if ["done", "error", "missing"].contains(&st_state.as_str()) {
            return tool_text(&st);
        }
        if std::time::Instant::now() >= deadline {
            return tool_text(&json!({
                "job_id": job_id,
                "state": "working",
                "hint": format!("poll {status_tool}(job_id)"),
            }));
        }
    }
}

/// Block on a render job when the caller asked for it. Same contract as a job
/// tool: 30s floor so a caller cannot spin, and a hint instead of a hang.
fn await_preview(conn: &Connection, job_id: &str, wait_seconds: i64) -> Value {
    let deadline =
        std::time::Instant::now() + std::time::Duration::from_secs(wait_seconds.clamp(30, 480) as u64);
    loop {
        let st = inspire::preview_status(conn, job_id);
        let state = st.get("state").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if ["done", "error", "missing"].contains(&state.as_str()) {
            return tool_text(&st);
        }
        if std::time::Instant::now() >= deadline {
            return tool_text(&json!({
                "job_id": job_id,
                "state": "working",
                "hint": "poll preview_status(job_id)",
            }));
        }
        std::thread::sleep(std::time::Duration::from_secs(2));
    }
}

/// one tool call; conn access via the closure style used elsewhere
fn call_tool(state: &McpState, name: &str, args: &Value) -> Value {
    let conn = match Connection::open(&state.db_path) {
        Ok(c) => c,
        Err(e) => return tool_error(&format!("db open failed: {e}")),
    };
    let _ = conn.pragma_update(None, "foreign_keys", "ON");
    let arg = |k: &str| args.get(k).cloned().unwrap_or(Value::Null);
    let astr = |k: &str| arg(k).as_str().unwrap_or("").to_string();
    match name {
        "save_url" => {
            let mut payload = json!({
                "url": astr("url"),
                "title": astr("title"),
                "note": astr("note"),
                "tags": arg("tags").as_array().cloned().unwrap_or_default(),
            });
            if let Some(imgs) = arg("image_urls").as_array() {
                if !imgs.is_empty() {
                    payload["image_urls"] = json!(imgs);
                }
            }
            match write::ensure_item(&conn, &payload) {
                Ok(v) => tool_text(&v),
                Err((code, msg)) => tool_error(&format!("save failed ({code}): {msg}")),
            }
        }
        "save_text" => {
            let text = astr("text");
            let title = {
                let t = astr("title");
                if t.is_empty() { text.chars().take(60).collect::<String>() } else { t }
            };
            let payload = json!({
                "text": text,
                "title": title,
                "source": if astr("source").is_empty() { "note".to_string() } else { astr("source") },
                "kind": "text",
                "tags": arg("tags").as_array().cloned().unwrap_or_default(),
            });
            match write::ensure_item(&conn, &payload) {
                Ok(v) => tool_text(&v),
                Err((code, msg)) => tool_error(&format!("save failed ({code}): {msg}")),
            }
        }
        "search_vault" => {
            let limit = arg("limit").as_i64().unwrap_or(12).clamp(1, 200);
            let res = vault::vault_search_pub(
                &conn,
                &astr("query"),
                "auto",
                limit,
                &astr("kind"),
                &astr("source"),
                &astr("hue"),
                &astr("tag"),
                0,
            );
            tool_text(&res)
        }
        "retrieve_vault_context" => {
            let seeds: Vec<String> = arg("seed_ids").as_array().map(|a| a.iter().filter_map(|s| s.as_str()).map(|s| s.to_string()).collect()).unwrap_or_default();
            let limit = arg("limit").as_i64().unwrap_or(12);
            tool_text(&context::vault_context(&conn, &astr("query"), &seeds, limit))
        }
        "get_vault_images" => {
            let ids: Vec<String> = arg("item_ids").as_array().map(|a| a.iter().filter_map(|s| s.as_str()).map(|s| s.to_string()).collect()).unwrap_or_default();
            let limit = arg("limit").as_i64().unwrap_or(8);
            let payload = context::vault_image_sources(&conn, &ids, limit);
            let mut out = tool_text(&payload);
            // attach image content blocks when files exist
            let mut content = out.get("content").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            for image in payload.get("images").and_then(|v| v.as_array()).into_iter().flatten() {
                let path = image.get("path").and_then(|v| v.as_str()).unwrap_or("");
                if let Ok(bytes) = std::fs::read(path) {
                    use base64::Engine;
                    let mime = if path.to_lowercase().ends_with(".png") { "image/png" } else { "image/jpeg" };
                    content.push(json!({
                        "type": "image",
                        "data": base64::engine::general_purpose::STANDARD.encode(&bytes),
                        "mimeType": mime,
                    }));
                }
            }
            if let Some(obj) = out.as_object_mut() {
                obj.insert("content".into(), json!(content));
            }
            out
        }
        "browse_vault" => {
            let limit = arg("limit").as_i64().unwrap_or(36);
            let payload = crate::contact_sheet::build(
                &conn,
                &state.data_dir,
                &astr("query"),
                limit,
                &astr("kind"),
                &astr("source"),
                &astr("hue"),
                &astr("tag"),
            );
            let mut out = tool_text(&payload);
            if let Some(sheet) = payload.get("sheet") {
                let path = sheet.get("path").and_then(|v| v.as_str()).unwrap_or("");
                if !path.is_empty() {
                    if let Ok(bytes) = std::fs::read(path) {
                        use base64::Engine;
                        let mut content = out.get("content").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                        content.push(json!({
                            "type": "image",
                            "data": base64::engine::general_purpose::STANDARD.encode(&bytes),
                            "mimeType": "image/jpeg",
                        }));
                        if let Some(obj) = out.as_object_mut() {
                            obj.insert("content".into(), json!(content));
                        }
                    }
                }
            }
            out
        }
        "similar_items" => {
            let limit = arg("limit").as_i64().unwrap_or(10);
            match maintain::all_similar_ranked(&conn, &astr("item_id")) {
                Ok(ranked) => {
                    let page = crate::search::filter_ranked(&conn, ranked, "", "", "", "", limit);
                    let items = crate::search::entries_from_ranked(&conn, page);
                    tool_text(&json!({"items": items}))
                }
                Err((code, msg)) => tool_error(&format!("similar failed ({code}): {msg}")),
            }
        }
        "get_item" => match vault::item_detail(&conn, &astr("item_id")) {
            Some(mut v) => {
                // Drop the ~14KB similar block from the MCP payload; the web
                // route /api/items/{id} keeps it (the UI renders it inline).
                if let Some(obj) = v.as_object_mut() {
                    obj.remove("similar");
                }
                tool_text(&v)
            }
            None => tool_error("item not found"),
        },
        "explain_item" => {
            let item_id = astr("item_id");
            let exists = vault::fetch_rows(&conn, "SELECT 1 FROM items WHERE id=?", &[json!(item_id)])
                .into_iter()
                .next()
                .is_some();
            if !exists {
                return tool_text_plain("item not found");
            }
            explain::queue_explain(&conn, &item_id, true);
            let wait_seconds = arg("wait_seconds").as_i64().unwrap_or(0);
            if wait_seconds <= 0 {
                return tool_text_plain("explainer queued — poll explain_item again or open the card");
            }
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(wait_seconds.clamp(10, 300) as u64);
            loop {
                std::thread::sleep(std::time::Duration::from_secs(2));
                if std::time::Instant::now() >= deadline {
                    return tool_text_plain("explainer still running");
                }
                let row = vault::fetch_rows(
                    &conn,
                    "SELECT status, data FROM explanations WHERE item_id=?",
                    &[json!(item_id)],
                )
                .into_iter()
                .next();
                let Some(row) = row else { continue };
                let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
                if status == "done" {
                    let data: Value = serde_json::from_str(row.get("data").and_then(|v| v.as_str()).unwrap_or("{}")).unwrap_or(json!({}));
                    let mut lines: Vec<String> = Vec::new();
                    for (key, label) in [
                        ("summary", "Summary"), ("visuals", "Visuals"), ("mood", "Mood"),
                        ("style_dna", "Style DNA"), ("why_it_fits", "Why it fits you"),
                        ("color_words", "Color words"), ("video_note", "Video note"),
                    ] {
                        if let Some(val) = data.get(key) {
                            let text = match val {
                                Value::Array(a) => a.iter().filter_map(|v| v.as_str()).collect::<Vec<_>>().join(", "),
                                Value::String(s) => s.clone(),
                                other => other.to_string(),
                            };
                            if !text.is_empty() {
                                lines.push(format!("{label}: {text}"));
                            }
                        }
                    }
                    return tool_text_plain(&lines.join("\n"));
                }
                if status == "failed" {
                    let err = serde_json::from_str::<Value>(row.get("data").and_then(|v| v.as_str()).unwrap_or("{}"))
                        .ok()
                        .and_then(|d| d.get("error").and_then(|e| e.as_str()).map(|s| s.to_string()))
                        .unwrap_or_else(|| "unknown".to_string());
                    return tool_text_plain(&format!("explainer failed: {err}"));
                }
            }
        }
        "vault_meta" => tool_text(&vault::meta(&conn)),
        "list_followups" => {
            // MCP keeps its single-shot shape (no paging), but an explicit
            // limit is honored: default 50, hard cap 300 so one call cannot
            // return the old ~88KB blob by accident.
            let limit = arg("limit").as_i64().unwrap_or(50).clamp(1, 300) as usize;
            let (items, _total) = vault::followups_query(
                &conn,
                &astr("status"),
                &astr("kind"),
                &astr("q"),
                "",
                "",
                limit,
                0,
            );
            if items.is_empty() {
                let status = if astr("status").is_empty() { "open".to_string() } else { astr("status") };
                return tool_text_plain(&format!("no {status} followups"));
            }
            let mut lines: Vec<String> = Vec::new();
            for f in items {
                let label = {
                    let t = f.get("title").and_then(|v| v.as_str()).unwrap_or("");
                    if t.is_empty() { f.get("url").and_then(|v| v.as_str()).unwrap_or("?") } else { t }
                };
                let why = f.get("why").and_then(|v| v.as_str()).unwrap_or("");
                let src = f.get("item_title").and_then(|v| v.as_str()).unwrap_or("");
                let mut row = format!("[{}] {}", f.get("kind").and_then(|v| v.as_str()).unwrap_or("?"), label);
                if let Some(url) = f.get("url").and_then(|v| v.as_str()) {
                    if !url.is_empty() {
                        row += &format!(" <{url}>");
                    }
                }
                if !src.is_empty() && src != label {
                    row += &format!(" — from: {src}");
                }
                if !why.is_empty() {
                    row += &format!(" ({why})");
                }
                lines.push(row);
            }
            tool_text_plain(&lines.join("\n"))
        }
        "delete_item" => {
            let result = write::delete_item(&conn, &astr("item_id"));
            match result {
                Ok(v) => tool_text_plain(&v.to_string()),
                Err((code, msg)) => tool_error(&format!("delete failed ({code}): {msg}")),
            }
        }
        "inspire" => {
            let params = json!({
                "project": if astr("project").is_empty() { "mixed".to_string() } else { astr("project") },
                "platform": if astr("platform").is_empty() { "any".to_string() } else { astr("platform") },
                "vibe": insplit(&astr("vibe")),
                "style": insplit(&astr("style")),
                "about": astr("about").trim().chars().take(600).collect::<String>(),
                "seed_id": "",
                "seed_ids": seed_ids_arg(args),
            });
            let job_id = inspire::start(&conn, &params);
            await_job(&conn, &job_id, arg("wait_seconds").as_i64().unwrap_or(0), "inspire_status")
        }
        "inspire_status" => tool_text(&inspire::status(&conn, &astr("job_id"))),
        "brief" => {
            let params = json!({
                "mode": "brief",
                "project": "mixed",
                "platform": "any",
                "vibe": Vec::<String>::new(),
                "style": Vec::<String>::new(),
                "about": astr("about").trim().chars().take(600).collect::<String>(),
                "seed_id": "",
                "seed_ids": seed_ids_arg(args),
            });
            let job_id = inspire::start(&conn, &params);
            await_job(&conn, &job_id, arg("wait_seconds").as_i64().unwrap_or(0), "brief_status")
        }
        "sparks" => {
            let params = json!({
                "mode": "sparks",
                "project": "mixed",
                "platform": "any",
                "vibe": Vec::<String>::new(),
                "style": Vec::<String>::new(),
                "about": astr("about").trim().chars().take(600).collect::<String>(),
                // Same clamps as the REST route; the engine clamps again.
                "count": arg("count").as_i64().unwrap_or(inspire::SPARKS_DEFAULT)
                    .clamp(inspire::SPARKS_MIN, inspire::SPARKS_MAX),
                "seed_id": "",
                "seed_ids": seed_ids_arg(args),
            });
            let job_id = inspire::start(&conn, &params);
            await_job(&conn, &job_id, arg("wait_seconds").as_i64().unwrap_or(0), "brief_status")
        }
        "export_brief" => {
            let job_id = astr("job_id");
            let format = {
                let f = astr("format").to_lowercase();
                if f.is_empty() { "json".to_string() } else { f }
            };
            if format == "html" {
                return match crate::inspire_export::build_export_html(&conn, &job_id) {
                    Ok((_name, html)) => tool_text_plain(&html),
                    Err(e) => tool_error(&format!("html export failed: {e}")),
                };
            }
            if format == "md" {
                let md = if inspire::status(&conn, &job_id).get("result").and_then(|r| r.get("mode")).and_then(|v| v.as_str()) == Some("direction") {
                    inspire::design_markdown(&conn, &job_id)
                } else {
                    inspire::brief_markdown(&conn, &job_id)
                };
                return match md {
                    Ok(text) => tool_text_plain(&text),
                    Err(e) => tool_error(&format!("markdown export failed: {e}")),
                };
            }
            let st = inspire::status(&conn, &job_id);
            if st.get("result").is_none() {
                tool_error(&format!("no finished result for {job_id}"))
            } else {
                let mode = st
                    .get("result")
                    .and_then(|r| r.get("mode"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("brief");
                tool_text(&json!({
                    "job_id": job_id,
                    "state": st.get("state").cloned().unwrap_or(json!("done")),
                    "updated_at": st.get("updated_at").cloned().unwrap_or(Value::Null),
                    "mode": mode,
                    "result": st.get("result").cloned().unwrap_or(Value::Null),
                }))
            }
        }
        "preview" => {
            let job_id = astr("job_id");
            let direction = inspire::direction_for_job(&conn, &job_id);
            if direction.as_object().map(|o| o.is_empty()).unwrap_or(true) {
                return tool_error(&format!("{job_id} has no single build to render — run a brief first"));
            }
            let asked = astr("subject");
            let subject = if asked.trim().is_empty() {
                inspire::subject_for_job(&conn, &job_id)
            } else {
                asked.trim().to_string()
            };
            let count = arg("count").as_i64().unwrap_or(2).clamp(1, 5) as usize;
            let quality = arg("quality").as_str().unwrap_or("medium").to_string();
            match inspire::preview_start(&conn, &job_id, &direction, &subject, count, &quality) {
                Ok(preview_job) => {
                    let wait = arg("wait_seconds").as_i64().unwrap_or(0);
                    if wait <= 0 {
                        tool_text(&json!({
                            "job_id": preview_job,
                            "subject": subject,
                            "state": "queued",
                            "hint": "poll preview_status(job_id)",
                        }))
                    } else {
                        await_preview(&conn, &preview_job, wait)
                    }
                }
                Err(e) => tool_error(&e),
            }
        }
        "preview_status" => {
            let job_id = astr("job_id");
            let wait = arg("wait_seconds").as_i64().unwrap_or(0);
            if wait <= 0 {
                tool_text(&inspire::preview_status(&conn, &job_id))
            } else {
                await_preview(&conn, &job_id, wait)
            }
        }
        "delete_briefs" => {
            let ids: Vec<String> = arg("job_ids")
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|v| match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                })
                .filter(|s| !s.trim().is_empty())
                .collect();
            if ids.is_empty() {
                tool_error("job_ids must be a non-empty list")
            } else if ids.len() > 200 {
                tool_error("delete at most 200 briefs at once")
            } else {
                tool_text(&inspire::delete_jobs(&conn, &ids))
            }
        }
        "delete_items" => {
            let ids: Vec<String> = arg("ids")
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|v| match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                })
                .collect();
            if ids.is_empty() {
                tool_error("ids must be a non-empty list")
            } else if ids.len() > write::MAX_IDS_PUBLIC {
                tool_error(&format!("delete at most {} at once", write::MAX_IDS_PUBLIC))
            } else {
                tool_text(&maintain::delete_similar(&conn, &ids))
            }
        }
        "get_settings" => tool_text(&vault::get_settings(&conn, &state.user)),
        "set_settings" => {
            let body = json!({ "settings": arg("settings") });
            match write::put_settings(&conn, &state.user, &body) {
                Ok(v) => tool_text(&v),
                Err((code, msg)) => tool_error(&format!("settings failed ({code}): {msg}")),
            }
        }
        "pause_source" => {
            let source = astr("source");
            if source.trim().is_empty() {
                return tool_error("source is required");
            }
            crate::gate::pause(&source);
            tool_text(&crate::gate::snapshot())
        }
        "resume_source" => {
            let source = astr("source");
            if source.trim().is_empty() {
                return tool_error("source is required");
            }
            crate::gate::resume(&source);
            tool_text(&crate::gate::snapshot())
        }
        "brief_status" => tool_text(&inspire::status(&conn, &astr("job_id"))),
        "inspire_styles" => {
            let hist = inspire::style_histogram(&conn);
            tool_text(&json!({
                "styles": hist.get("styles").cloned().unwrap_or(json!({})),
                "total": hist.get("total").cloned().unwrap_or(json!(0)),
                "projects": ["web", "app", "game", "poster", "identity", "engine", "mixed"],
                "platforms": ["web", "android", "ios", "desktop", "any"],
                "vibes": ["retro-futuristic", "brutalist", "minimal", "dark", "playful",
                          "editorial", "organic", "techy", "glassy", "noisy"],
            }))
        }
        "import_bookmarks" => {
            let filename = {
                let f = astr("filename");
                if f.is_empty() { "import.csv".to_string() } else { f }
            };
            let content = astr("content");
            if content.trim().is_empty() {
                tool_error("content is empty")
            } else {
                tool_text(&maintain::run_import(&conn, content.as_bytes(), &filename))
            }
        }
        "set_followup_status" => {
            let body = json!({"status": astr("status")});
            match write::update_followup(&conn, &astr("followup_id"), &body) {
                Ok(v) => tool_text(&v),
                Err((code, msg)) => tool_error(&format!("update failed ({code}): {msg}")),
            }
        }
        "attach_note" => {
            let body = json!({"note": astr("note")});
            match write::set_note(&conn, &astr("item_id"), &body) {
                Ok(v) => tool_text(&v),
                Err((code, msg)) => tool_error(&format!("note failed ({code}): {msg}")),
            }
        }
        "set_tags" => {
            let body = json!({"tags": arg("tags").as_array().cloned().unwrap_or_default()});
            match write::add_tags(&conn, &astr("item_id"), &body) {
                Ok(v) => tool_text(&v),
                Err((code, msg)) => tool_error(&format!("tags failed ({code}): {msg}")),
            }
        }
        "trash_restore" => match write::trash_restore(&conn, &astr("item_id")) {
            Ok(v) => tool_text(&v),
            Err((code, msg)) => tool_error(&format!("restore failed ({code}): {msg}")),
        },
        "trash_destroy" => match write::trash_destroy(&conn, &astr("item_id")) {
            Ok(v) => tool_text(&v),
            Err((code, msg)) => tool_error(&format!("destroy failed ({code}): {msg}")),
        },
        "cleanup_delete" => {
            let ids: Vec<String> = arg("ids")
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|v| match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                })
                .collect();
            if ids.is_empty() {
                tool_error("ids must be a non-empty list")
            } else if ids.len() > write::MAX_IDS_PUBLIC {
                tool_error(&format!("delete at most {} at once", write::MAX_IDS_PUBLIC))
            } else {
                tool_text(&maintain::delete_similar(&conn, &ids))
            }
        }
        "slop_score" => tool_text(&slop::score(&astr("html"))),
        _ => tool_error(&format!("unknown tool: {name}")),
    }
}

/// Handle one POST /mcp JSON-RPC request.
pub fn handle_post(state: &McpState, body: &[u8]) -> Response {
    let req: Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(e) => {
            return rpc_error(Value::Null, -32700, &format!("parse error: {e}"));
        }
    };
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    match method {
        "initialize" => {
            let result = json!({
                "protocolVersion": "2025-03-26",
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": "taste-engine", "version": "1.0.0-rs", "title": "taste-engine"},
                "instructions": "Personal taste engine: save posts, search by vibe/theme/color, retrieve compact source-linked context, inspect saved images, find similar items, and get verbose explainers.",
            });
            rpc_result(id, result)
        }
        "notifications/initialized" | "notifications/cancelled" => StatusCode::ACCEPTED.into_response(),
        "ping" => rpc_result(id, json!({})),
        "tools/list" => rpc_result(id, tool_defs()),
        "tools/call" => {
            let params = req.get("params").cloned().unwrap_or(json!({}));
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            let result = call_tool(state, &name, &args);
            rpc_result(id, result)
        }
        other => rpc_error(id, -32601, &format!("method not found: {other}")),
    }
}

fn rpc_result(id: Value, result: Value) -> Response {
    let body = json!({"jsonrpc": "2.0", "id": id, "result": result});
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        body.to_string(),
    )
        .into_response()
}

fn rpc_error(id: Value, code: i32, message: &str) -> Response {
    let body = json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}});
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        body.to_string(),
    )
        .into_response()
}

