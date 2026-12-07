//! te — command line client for a running Taste Engine server.
//!
//! Auth: TE_TOKEN (bearer, created with `te token create`) or TE_BASIC
//! `user:pass`. Base URL: TE_URL, default http://127.0.0.1:8770.
//!
//!   te ls [--limit 20] [--kind image] [--source x]
//!   te search scenic --limit 10
//!   te save https://x.com/user/status/1
//!   te brief [about] [--seed id,id] [--kind 3dprint]
//!   te sparks [about] [--seed id,id] [--count 8]
//!   te rm id id id
//!   te settings [key=value ...]
//!   te export <job_id> [--json|--md|--html]
//!   te sources [pause|resume <source>]
//!   te gates
//!   te origin <media_id>
//!   te token create [name] | te token list | te token rm <id>

use std::env;
use std::process::exit;

fn base() -> String {
    env::var("TE_URL").unwrap_or_else(|_| "http://127.0.0.1:8770".to_string())
}

fn auth_header() -> Option<String> {
    if let Ok(tok) = env::var("TE_TOKEN") {
        if !tok.trim().is_empty() {
            return Some(format!("Bearer {}", tok.trim()));
        }
    }
    // TE_BASIC, else the server's own TV_USER/TV_PASS. The container carries those,
    // so `docker exec taste-engine /app/te gates` works with no extra flags.
    let pair = env::var("TE_BASIC").ok().or_else(|| match (env::var("TV_USER"), env::var("TV_PASS")) {
        (Ok(u), Ok(p)) if !u.is_empty() && !p.is_empty() => Some(format!("{u}:{p}")),
        _ => None,
    });
    if let Some(b) = pair {
        if let Some((u, p)) = b.split_once(':') {
            use base64::Engine;
            let raw = base64::engine::general_purpose::STANDARD.encode(format!("{u}:{p}"));
            return Some(format!("Basic {raw}"));
        }
    }
    None
}

fn req(method: &str, path: &str, body: Option<String>) -> (u16, String) {
    let url = format!("{}{}", base(), path);
    let mut r = match method {
        "GET" => ureq::get(&url),
        "POST" => ureq::post(&url),
        "PUT" => ureq::put(&url),
        "DELETE" => ureq::delete(&url),
        _ => ureq::get(&url),
    };
    if let Some(a) = auth_header() {
        r = r.set("Authorization", &a);
    }
    let result = if let Some(b) = body {
        r.set("Content-Type", "application/json").send_string(&b)
    } else {
        r.call()
    };
    match result {
        Ok(resp) => {
            let code = resp.status();
            (code, resp.into_string().unwrap_or_default())
        }
        Err(ureq::Error::Status(code, resp)) => (code, resp.into_string().unwrap_or_default()),
        Err(e) => (0, format!("{{\"detail\":\"{e}\"}}")),
    }
}

fn req_ct(method: &str, path: &str, ct: &str, body: String) -> (u16, String) {
    let url = format!("{}{}", base(), path);
    let mut r = match method {
        "POST" => ureq::post(&url),
        _ => ureq::get(&url),
    };
    if let Some(a) = auth_header() {
        r = r.set("Authorization", &a);
    }
    let result = r.set("Content-Type", ct).send_string(&body);
    match result {
        Ok(resp) => (resp.status(), resp.into_string().unwrap_or_default()),
        Err(ureq::Error::Status(code, resp)) => (code, resp.into_string().unwrap_or_default()),
        Err(e) => (0, format!("{{\"detail\":\"{e}\"}}")),
    }
}

fn pretty(raw: &str) {
    match serde_json::from_str::<serde_json::Value>(raw) {
        Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
        Err(_) => println!("{raw}"),
    }
}

fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

fn positional(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut skip = false;
    for a in args {
        if skip {
            skip = false;
            continue;
        }
        if a.starts_with("--") {
            skip = true;
            continue;
        }
        out.push(a.clone());
    }
    out
}

fn main() {
    // Rust ignores SIGPIPE, so a closed pipe makes println! panic. Restore the
    // Unix default so `te ls | head` exits quietly like every other CLI.
    #[cfg(unix)]
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_DFL);
    }
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("usage: te <ls|search|save|detail|delete|rm|explain|refresh|note|tags|followup|trash|cleanup|inspire|brief|sparks|preview|briefs|export|settings|slop|import|sources|gates|origin|token> [args]");
        exit(2);
    }
    let pos = positional(&args);
    let cmd = pos.first().map(|s| s.as_str()).unwrap_or("");
    let limit = flag(&args, "--limit").unwrap_or_else(|| "20".to_string());
    match cmd {
        "ls" => {
            let mut q = format!("/api/items?limit={limit}");
            if let Some(k) = flag(&args, "--kind") {
                q.push_str(&format!("&kind={k}"));
            }
            if let Some(s) = flag(&args, "--source") {
                q.push_str(&format!("&source={s}"));
            }
            let (code, body) = req("GET", &q, None);
            if code != 200 {
                pretty(&body);
                exit(1);
            }
            let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
            let items = v.get("items").and_then(|i| i.as_array()).cloned().unwrap_or_default();
            for it in &items {
                println!(
                    "{}  {:<6} {:<12} {}",
                    it.get("id").and_then(|x| x.as_str()).unwrap_or(""),
                    it.get("kind").and_then(|x| x.as_str()).unwrap_or(""),
                    it.get("source").and_then(|x| x.as_str()).unwrap_or(""),
                    it.get("title").and_then(|x| x.as_str()).unwrap_or("").chars().take(70).collect::<String>(),
                );
            }
            eprintln!("{} shown", items.len());
        }
        "search" => {
            let q = pos.get(1).cloned().unwrap_or_default();
            if q.is_empty() {
                eprintln!("usage: te search <query>");
                exit(2);
            }
            let enc = urlencode(&q);
            let (code, body) = req("GET", &format!("/api/search?q={enc}&limit={limit}"), None);
            if code != 200 {
                pretty(&body);
                exit(1);
            }
            let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
            for it in v.get("items").and_then(|i| i.as_array()).cloned().unwrap_or_default() {
                println!(
                    "{:.3}  {}  {}",
                    it.get("similarity").and_then(|x| x.as_f64()).unwrap_or(0.0),
                    it.get("id").and_then(|x| x.as_str()).unwrap_or(""),
                    it.get("title").and_then(|x| x.as_str()).unwrap_or("").chars().take(70).collect::<String>(),
                );
            }
        }
        "save" => {
            let url = pos.get(1).cloned().unwrap_or_default();
            if url.is_empty() {
                eprintln!("usage: te save <url>");
                exit(2);
            }
            let body = serde_json::json!({ "url": url }).to_string();
            let (code, out) = req("POST", "/api/items", Some(body));
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        "sources" => {
            let sub = pos.get(1).map(|s| s.as_str()).unwrap_or("");
            if sub == "pause" || sub == "resume" {
                let source = pos.get(2).cloned().unwrap_or_default();
                if source.is_empty() {
                    eprintln!("usage: te sources {sub} <source>");
                    exit(2);
                }
                let (code, body) = req("POST", &format!("/api/sources/{source}/{sub}"), None);
                pretty(&body);
                if code >= 400 {
                    exit(1);
                }
                return;
            }
            let (code, body) = req("GET", "/api/sources", None);
            if code != 200 {
                pretty(&body);
                exit(1);
            }
            let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
            for s in v.get("sources").and_then(|a| a.as_array()).cloned().unwrap_or_default() {
                println!(
                    "{:<10} {:<12} sync={:<7} hosts={}",
                    s.get("id").and_then(|x| x.as_str()).unwrap_or(""),
                    s.get("label").and_then(|x| x.as_str()).unwrap_or(""),
                    s.get("sync").and_then(|x| x.as_str()).unwrap_or(""),
                    s.get("hosts").and_then(|h| h.as_array()).map(|h| h.len()).unwrap_or(0),
                );
            }
        }
        "gates" => {
            let (code, body) = req("GET", "/api/sources/gates", None);
            if code != 200 {
                pretty(&body);
                exit(1);
            }
            let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
            for s in v.get("sources").and_then(|a| a.as_array()).cloned().unwrap_or_default() {
                let state = s.get("state").and_then(|x| x.as_str()).unwrap_or("closed");
                let retry = s.get("retry_in_ms").and_then(|x| x.as_i64()).unwrap_or(0);
                println!(
                    "{:<10} {:<14} {:>4}s  {}/{}",
                    s.get("source").and_then(|x| x.as_str()).unwrap_or(""),
                    state,
                    retry / 1000,
                    s.get("requests_last_hour").and_then(|x| x.as_i64()).unwrap_or(0),
                    s.get("budget_per_hour").and_then(|x| x.as_i64()).unwrap_or(0),
                );
            }
        }
        "origin" => {
            let id = pos.get(1).cloned().unwrap_or_default();
            if id.is_empty() {
                eprintln!("usage: te origin <media_id>");
                exit(2);
            }
            let (code, body) = req("GET", &format!("/api/media/{id}/origin"), None);
            pretty(&body);
            if code >= 400 {
                exit(1);
            }
        }
        "token" => {
            let sub = pos.get(1).map(|s| s.as_str()).unwrap_or("list");
            match sub {
                "create" => {
                    let name = pos.get(2).cloned().unwrap_or_else(|| "cli".to_string());
                    let body = serde_json::json!({ "name": name }).to_string();
                    let (code, out) = req("POST", "/api/tokens", Some(body));
                    pretty(&out);
                    if code >= 400 {
                        eprintln!("token create needs TE_BASIC=<user>:<pass> (Basic auth)");
                        exit(1);
                    }
                }
                "rm" | "delete" => {
                    let id = pos.get(2).cloned().unwrap_or_default();
                    let (code, out) = req("DELETE", &format!("/api/tokens/{id}"), None);
                    pretty(&out);
                    if code >= 400 {
                        exit(1);
                    }
                }
                _ => {
                    let (code, out) = req("GET", "/api/tokens", None);
                    pretty(&out);
                    if code >= 400 {
                        exit(1);
                    }
                }
            }
        }
        "import" => {
            let path = pos.get(1).cloned().unwrap_or_default();
            if path.is_empty() {
                eprintln!("usage: te import <file.csv|file.json>");
                exit(2);
            }
            let bytes = std::fs::read(&path).unwrap_or_default();
            if bytes.is_empty() {
                eprintln!("cannot read {path}");
                exit(2);
            }
            let filename = std::path::Path::new(&path)
                .file_name()
                .and_then(|f| f.to_str())
                .unwrap_or("import.csv")
                .to_string();
            let content = String::from_utf8_lossy(&bytes);
            let boundary = format!("----te{}", std::process::id());
            let body = format!(
                "--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{f}\"\r\nContent-Type: application/octet-stream\r\n\r\n{c}\r\n--{b}--\r\n",
                b = boundary, f = filename, c = content
            );
            let ct = format!("multipart/form-data; boundary={boundary}");
            let (code, out) = req_ct("POST", "/api/import", &ct, body);
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        "detail" => {
            let id = pos.get(1).cloned().unwrap_or_default();
            if id.is_empty() {
                eprintln!("usage: te detail <item_id>");
                exit(2);
            }
            let (code, body) = req("GET", &format!("/api/items/{id}"), None);
            pretty(&body);
            if code >= 400 {
                exit(1);
            }
        }
        "delete" => {
            let id = pos.get(1).cloned().unwrap_or_default();
            if id.is_empty() {
                eprintln!("usage: te delete <item_id>");
                exit(2);
            }
            let (code, body) = req("DELETE", &format!("/api/items/{id}"), None);
            pretty(&body);
            if code >= 400 {
                exit(1);
            }
        }
        "explain" | "refresh" => {
            let id = pos.get(1).cloned().unwrap_or_default();
            if id.is_empty() {
                eprintln!("usage: te {cmd} <item_id>");
                exit(2);
            }
            let (code, body) = req("POST", &format!("/api/items/{id}/{cmd}"), None);
            pretty(&body);
            if code >= 400 {
                exit(1);
            }
        }
        "note" => {
            let id = pos.get(1).cloned().unwrap_or_default();
            let note = pos.get(2..).map(|s| s.join(" ")).unwrap_or_default();
            if id.is_empty() || note.trim().is_empty() {
                eprintln!("usage: te note <item_id> <text>");
                exit(2);
            }
            let body = serde_json::json!({ "note": note }).to_string();
            let (code, out) = req("POST", &format!("/api/items/{id}/note"), Some(body));
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        "tags" => {
            let id = pos.get(1).cloned().unwrap_or_default();
            let tags: Vec<String> = pos
                .get(2)
                .map(|s| {
                    s.split(',')
                        .map(|t| t.trim().to_string())
                        .filter(|t| !t.is_empty())
                        .collect()
                })
                .unwrap_or_default();
            if id.is_empty() {
                eprintln!("usage: te tags <item_id> tag1,tag2   (no tags = clear)");
                exit(2);
            }
            let body = serde_json::json!({ "tags": tags }).to_string();
            let (code, out) = req("POST", &format!("/api/items/{id}/tags"), Some(body));
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        "followup" => {
            let id = pos.get(1).cloned().unwrap_or_default();
            let status = pos.get(2).cloned().unwrap_or_else(|| "open".to_string());
            if id.is_empty() {
                eprintln!("usage: te followup <followup_id> [open|done|dismissed]");
                exit(2);
            }
            let body = serde_json::json!({ "status": status }).to_string();
            let (code, out) = req("POST", &format!("/api/followups/{id}"), Some(body));
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        "trash" => {
            let sub = pos.get(1).map(|s| s.as_str()).unwrap_or("list");
            let (method, path) = match sub {
                "list" => ("GET", "/api/trash".to_string()),
                "purge" => ("POST", "/api/trash/purge".to_string()),
                "restore-all" => ("POST", "/api/trash/restore-all".to_string()),
                "restore" | "destroy" => {
                    let id = pos.get(2).cloned().unwrap_or_default();
                    if id.is_empty() {
                        eprintln!("usage: te trash {sub} <item_id>");
                        exit(2);
                    }
                    ("POST", format!("/api/trash/{id}/{sub}"))
                }
                _ => {
                    eprintln!("usage: te trash [list|restore <id>|destroy <id>|purge|restore-all]");
                    exit(2);
                }
            };
            let (code, body) = req(method, &path, None);
            if sub == "list" && code == 200 {
                let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                let items = v.get("items").and_then(|i| i.as_array()).cloned().unwrap_or_default();
                println!("{} trashed", items.len());
                for it in items {
                    println!(
                        "{}  {}",
                        it.get("id").and_then(|x| x.as_str()).unwrap_or(""),
                        it.get("title").and_then(|x| x.as_str()).unwrap_or("").chars().take(70).collect::<String>(),
                    );
                }
            } else {
                pretty(&body);
            }
            if code >= 400 {
                exit(1);
            }
        }
        "cleanup" => {
            let sub = pos.get(1).map(|s| s.as_str()).unwrap_or("groups");
            match sub {
                "groups" => {
                    let (code, body) = req("GET", "/api/cleanup/groups", None);
                    if code != 200 {
                        pretty(&body);
                        exit(1);
                    }
                    let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                    let groups = v.get("groups").and_then(|g| g.as_array()).cloned().unwrap_or_default();
                    println!("{} groups, scanned {}", groups.len(), v.get("scanned").and_then(|x| x.as_i64()).unwrap_or(0));
                    for g in groups {
                        println!(
                            "{} x{}  {}",
                            g.get("evidence").and_then(|e| e.as_array()).map(|e| e.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join("+")).unwrap_or_default(),
                            g.get("size").and_then(|x| x.as_i64()).unwrap_or(0),
                            g.get("leader").and_then(|x| x.as_str()).unwrap_or(""),
                        );
                    }
                }
                "delete" => {
                    let ids: Vec<String> = pos.get(2..).unwrap_or(&[]).to_vec();
                    if ids.is_empty() {
                        eprintln!("usage: te cleanup delete <item_id>...");
                        exit(2);
                    }
                    let body = serde_json::json!({ "ids": ids }).to_string();
                    let (code, out) = req("POST", "/api/cleanup/delete", Some(body));
                    pretty(&out);
                    if code >= 400 {
                        exit(1);
                    }
                }
                _ => {
                    eprintln!("usage: te cleanup [groups|delete <item_id>...]");
                    exit(2);
                }
            }
        }
        "inspire" | "brief" | "sparks" => {
            let about = pos.get(1..).map(|s| s.join(" ")).unwrap_or_default();
            let mode = match cmd {
                "brief" => "brief",
                "sparks" => "sparks",
                _ => "direction",
            };
            let mut body = serde_json::json!({ "mode": mode, "about": about });
            // --seed r0,r1 / --seed id id: the same seeding the website does, so a
            // direction job from the CLI is not blind.
            if let Some(raw) = flag(&args, "--seed") {
                let ids: Vec<String> = raw
                    .split(|c: char| c == ',' || c.is_whitespace())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                if !ids.is_empty() {
                    body["seed_ids"] = serde_json::json!(ids);
                }
            }
            if let Some(kind) = flag(&args, "--kind") {
                if !kind.trim().is_empty() {
                    body["kind"] = serde_json::json!(kind.trim().to_lowercase());
                }
            }
            if cmd == "sparks" {
                if let Some(n) = flag(&args, "--count").and_then(|v| v.trim().parse::<i64>().ok()) {
                    body["count"] = serde_json::json!(n);
                }
            }
            let (code, out) = req("POST", "/api/inspire", Some(body.to_string()));
            if code >= 400 {
                pretty(&out);
                exit(1);
            }
            let v: serde_json::Value = serde_json::from_str(&out).unwrap_or_default();
            let job = v.get("job_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            eprintln!("job {job} queued; polling");
            for _ in 0..180 {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let (_, st) = req("GET", &format!("/api/inspire/{job}"), None);
                let s: serde_json::Value = serde_json::from_str(&st).unwrap_or_default();
                match s.get("state").and_then(|x| x.as_str()).unwrap_or("") {
                    "done" => {
                        if cmd == "sparks" {
                            print_sparks(&s);
                        } else {
                            pretty(&st);
                        }
                        return;
                    }
                    "error" | "missing" => {
                        pretty(&st);
                        exit(1);
                    }
                    _ => {}
                }
            }
            eprintln!("timed out waiting for {job}");
            exit(1);
        }
        "export" => {
            let job = pos.get(1).cloned().unwrap_or_default();
            if job.is_empty() {
                eprintln!("usage: te export <job_id> [--json|--md|--html]");
                exit(2);
            }
            // JSON is the default: an artifact a CLI or an agent can consume.
            let path = if args.iter().any(|a| a == "--md") {
                format!("/api/inspire/{job}/brief.md")
            } else if args.iter().any(|a| a == "--html") {
                format!("/api/inspire/{job}/export")
            } else {
                format!("/api/inspire/{job}/brief.json")
            };
            let (code, body) = req("GET", &path, None);
            print!("{body}");
            if !body.ends_with('\n') {
                println!();
            }
            if code >= 400 {
                exit(1);
            }
        }
        "preview" => {
            let job = pos.get(1).cloned().unwrap_or_default();
            if job.is_empty() {
                eprintln!("usage: te preview <job_id> [--subject \"...\"]");
                exit(2);
            }
            // The server builds the render direction from the job's own brief, so
            // the CLI never has to invent one the way a client would.
            let mut body = serde_json::json!({});
            if let Some(subject) = flag(&args, "--subject") {
                if !subject.trim().is_empty() {
                    body["subject"] = serde_json::json!(subject.trim());
                }
            }
            let (code, out) = req("POST", &format!("/api/inspire/{job}/preview"), Some(body.to_string()));
            if code >= 400 {
                pretty(&out);
                exit(1);
            }
            let v: serde_json::Value = serde_json::from_str(&out).unwrap_or_default();
            let render = v.get("job_id").and_then(|x| x.as_str()).unwrap_or("").to_string();
            eprintln!(
                "render {render} queued for: {}",
                v.get("subject").and_then(|x| x.as_str()).unwrap_or("")
            );
            for _ in 0..180 {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let (_, st) = req("GET", &format!("/api/inspire/preview/{render}"), None);
                let s: serde_json::Value = serde_json::from_str(&st).unwrap_or_default();
                match s.get("state").and_then(|x| x.as_str()).unwrap_or("") {
                    "done" => {
                        let images = s
                            .get("result")
                            .and_then(|r| r.get("images"))
                            .and_then(|i| i.as_array())
                            .cloned()
                            .unwrap_or_default();
                        for img in images {
                            println!("{}", img.as_str().unwrap_or(&img.to_string()));
                        }
                        return;
                    }
                    "error" | "missing" => {
                        pretty(&st);
                        exit(1);
                    }
                    _ => {}
                }
            }
            eprintln!("timed out waiting for render {render}");
            exit(1);
        }
        "briefs" => {
            // `te briefs rm <job>...` — the gallery verb the website and the app have.
            let sub = pos.get(1).cloned().unwrap_or_default();
            let ids: Vec<String> = pos.get(2..).unwrap_or(&[]).to_vec();
            if sub != "rm" || ids.is_empty() {
                eprintln!("usage: te briefs rm <job_id> [job_id ...]");
                exit(2);
            }
            let body = serde_json::json!({ "job_ids": ids }).to_string();
            let (code, out) = req("POST", "/api/inspire/delete", Some(body));
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        "rm" | "remove" => {
            let ids: Vec<String> = pos.get(1..).unwrap_or(&[]).to_vec();
            if ids.is_empty() {
                eprintln!("usage: te rm <item_id> [item_id ...]");
                exit(2);
            }
            let body = serde_json::json!({ "ids": ids }).to_string();
            let (code, out) = req("POST", "/api/cleanup/delete", Some(body));
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        "settings" => {
            let overrides: Vec<String> = pos.get(1..).unwrap_or(&[]).to_vec();
            if overrides.is_empty() {
                let (code, body) = req("GET", "/api/settings", None);
                pretty(&body);
                if code >= 400 {
                    exit(1);
                }
                return;
            }
            // Merge, do not replace: `te settings gridSize=6` must not wipe the rest.
            let (code, body) = req("GET", "/api/settings", None);
            if code != 200 {
                pretty(&body);
                exit(1);
            }
            let current: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
            let mut settings = current.get("settings").cloned().unwrap_or(serde_json::json!({}));
            if !settings.is_object() {
                settings = serde_json::json!({});
            }
            for pair in overrides {
                let Some((key, raw)) = pair.split_once('=') else {
                    eprintln!("usage: te settings [key=value ...]");
                    exit(2);
                };
                let key = key.trim();
                if key.is_empty() {
                    eprintln!("usage: te settings [key=value ...]");
                    exit(2);
                }
                // bare JSON scalars stay typed; anything else is the literal string
                let value: serde_json::Value =
                    serde_json::from_str(raw).unwrap_or_else(|_| serde_json::json!(raw));
                settings[key] = value;
            }
            let payload = serde_json::json!({ "settings": settings }).to_string();
            let (code, out) = req("PUT", "/api/settings", Some(payload));
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        "slop" => {
            use std::io::Read as _;
            let mut html = String::new();
            std::io::stdin().read_to_string(&mut html).ok();
            if html.trim().is_empty() {
                eprintln!("usage: cat page.html | te slop");
                exit(2);
            }
            let (code, out) = req("POST", "/api/slop", Some(html));
            pretty(&out);
            if code >= 400 {
                exit(1);
            }
        }
        other => {
            eprintln!("unknown command: {other}");
            exit(2);
        }
    }
}

/// Sparks are a scan sheet, so print them as one: number, name, one line, why,
/// refs. A JSON dump of eight one-liners is unreadable in a terminal.
fn print_sparks(status: &serde_json::Value) {
    let result = status.get("result").cloned().unwrap_or_default();
    let sparks = result
        .get("sparks")
        .and_then(|s| s.as_array())
        .cloned()
        .unwrap_or_default();
    if sparks.is_empty() {
        eprintln!("no sparks in that job");
        return;
    }
    if let Some(about) = result.get("about").and_then(|v| v.as_str()) {
        if !about.trim().is_empty() {
            println!("{about}\n");
        }
    }
    for (i, s) in sparks.iter().enumerate() {
        let field = |k: &str| s.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        let refs = s
            .get("refs")
            .and_then(|r| r.as_array())
            .map(|a| a.iter().filter_map(|v| v.as_str()).collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        println!("{}. {}", i + 1, field("title"));
        println!("   {}", field("one_liner"));
        let why = field("why_now");
        if !why.is_empty() {
            println!("   why: {why}");
        }
        if !refs.is_empty() {
            println!("   refs: {refs}");
        }
        println!();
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
