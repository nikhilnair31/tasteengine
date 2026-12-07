//! Brief gate: the kind contract and the recency check.
//!
//! Both are deterministic and model-free. The kind contract reads the returned
//! JSON and asks whether the sections the kind needs are actually there; the
//! recency check compares the new brief's wording against the last ten briefs so
//! consecutive runs stop restating each other. Neither function calls a model.

use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::HashSet;

use crate::vault;

/// Words that carry no subject. They are dropped before two briefs are compared,
/// otherwise every brief would overlap on the same scaffolding.
const STOPWORDS: &[&str] = &[
    "the", "and", "for", "with", "that", "this", "from", "into", "your", "their",
    "have", "will", "make", "made", "build", "built", "using", "uses", "used", "one",
    "two", "three", "four", "into", "over", "than", "then", "when", "where", "what",
    "which", "while", "each", "every", "some", "more", "most", "very", "small", "line",
    "single", "along", "around", "through", "without", "inside", "outside", "part",
    "parts", "step", "steps", "first", "second", "third", "same", "only", "keep",
];

fn lower_words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '-' && c != '_')
        .filter(|w| w.chars().count() >= 4)
        .filter(|w| !STOPWORDS.contains(w))
        .map(|w| w.to_string())
        .collect()
}

fn blob(value: &Value) -> String {
    let mut out = String::new();
    fn walk(v: &Value, out: &mut String) {
        match v {
            Value::String(s) => {
                out.push_str(s);
                out.push('\n');
            }
            Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
            Value::Object(o) => o.iter().for_each(|(_, x)| walk(x, out)),
            _ => {}
        }
    }
    walk(value, &mut out);
    out.to_lowercase()
}

fn has_any(blob: &str, words: &[&str]) -> bool {
    words.iter().any(|w| blob.contains(w))
}

fn arr_at<'a>(brief: &'a Value, path: &[&str]) -> &'a [Value] {
    let mut cur = brief;
    for key in path {
        cur = match cur.get(key) {
            Some(v) => v,
            None => return &[],
        };
    }
    cur.as_array().map(|a| a.as_slice()).unwrap_or(&[])
}

fn text_at(brief: &Value, key: &str) -> String {
    brief.get(key).and_then(|v| v.as_str()).unwrap_or("").trim().to_string()
}

fn has_type_system(brief: &Value) -> bool {
    brief
        .get("type_system")
        .map(|v| {
            !v.is_null()
                && v.get("families")
                    .and_then(|f| f.as_array())
                    .map(|f| !f.is_empty())
                    .unwrap_or(false)
        })
        .unwrap_or(false)
}

fn parts(brief: &Value) -> &[Value] {
    arr_at(brief, &["build", "parts"])
}

/// How many build parts carry a concrete number (a quantity, a dimension, a
/// voltage). This is the BOM check for electronics and the "real spec" check for
/// everything else.
fn parts_with_digits(brief: &Value) -> usize {
    parts(brief)
        .iter()
        .filter(|p| {
            let what = p.get("what").and_then(|v| v.as_str()).unwrap_or("");
            what.chars().any(|c| c.is_ascii_digit())
        })
        .count()
}

/// The kind contract. Returns the contract violations as short, user-facing
/// labels; an empty list means the brief is valid for that kind.
pub fn validate(brief: &Value, kind: &str) -> Vec<String> {
    let mut issues: Vec<String> = Vec::new();
    let b = blob(brief);
    let kind = if kind.trim().is_empty() {
        brief.get("kind").and_then(|v| v.as_str()).unwrap_or("other").trim().to_lowercase()
    } else {
        kind.trim().to_lowercase()
    };
    let part_count = parts(brief).len();
    let theme_count = arr_at(brief, &["themes"]).len();
    let palette_count = arr_at(brief, &["palette"]).len();
    let make_count = arr_at(brief, &["make"]).len();
    let prompt_len = text_at(brief, "build_prompt").chars().count();
    let ts = has_type_system(brief);

    match kind.as_str() {
        "website" | "app" => {
            if text_at(brief, "title").is_empty() || text_at(brief, "one_liner").is_empty() {
                issues.push("missing hero copy (title and one_liner)".into());
            }
            if part_count < 3 {
                issues.push(format!("needs at least 3 screens/parts, found {part_count}"));
            }
            if palette_count < 4 {
                issues.push(format!("needs 4-6 palette roles, found {palette_count}"));
            }
            if !ts {
                issues.push("missing type system".into());
            }
            if prompt_len < 120 {
                issues.push(format!("build_prompt is {prompt_len} chars, needs 120+"));
            }
            if has_any(&b, &["wiring", "pin table", "gpio", "pinout"]) {
                issues.push("forbidden: wiring/pin table in a software brief".into());
            }
        }
        "game" => {
            if text_at(brief, "build").is_empty()
                && brief.get("build").and_then(|v| v.get("shape")).is_none()
            {
                issues.push("missing core loop".into());
            }
            if part_count < 3 {
                issues.push(format!("needs 3-5 mechanics, found {part_count}"));
            }
            if !has_any(&b, &["loop"]) {
                issues.push("the core loop is never named".into());
            }
            if !has_any(&b, &["premise", "plot", "story", "narrative", "setting", "world"]) {
                issues.push("missing plot or premise".into());
            }
            if make_count < 3 {
                issues.push("missing progression/build order".into());
            }
            if has_any(&b, &["wiring", "pin table", "pinout"]) {
                issues.push("forbidden: wiring in a game brief".into());
            }
        }
        "electronics" => {
            if part_count < 3 {
                issues.push(format!("BOM needs 3+ parts, found {part_count}"));
            }
            if parts_with_digits(brief) < 2 {
                issues.push("BOM parts carry no quantity, value or spec".into());
            }
            if !has_any(&b, &["volt", "power", "battery", "mah", "current", " 5v", "3.3v", "12v"]) {
                issues.push("missing power budget".into());
            }
            if !has_any(&b, &["pin", "gpio", "i2c", "spi", "uart", "sda", "scl", "analog"]) {
                issues.push("missing pin table".into());
            }
            if !has_any(&b, &["enclosure", "case", "housing", "shell", "pcb", "board"]) {
                issues.push("missing enclosure/board note".into());
            }
            if !has_any(&b, &["firmware", "esp32", "arduino", "micropython", "circuitpython", "sketch", "driver"]) {
                issues.push("missing firmware note".into());
            }
            if ts {
                issues.push("forbidden: type system on an electronics build".into());
            }
        }
        "3dprint" => {
            if !has_any(&b, &["layer height", "layer", "infill"]) {
                issues.push("missing print settings (layer, infill)".into());
            }
            if !has_any(&b, &["infill"]) {
                issues.push("missing infill percentage".into());
            }
            if !has_any(&b, &["supports", "support"]) {
                issues.push("missing support setting".into());
            }
            if !has_any(&b, &["pla", "petg", "abs", "asa", "resin", "tpu", "material"]) {
                issues.push("missing material".into());
            }
            if part_count < 2 {
                issues.push("missing form and dimensions".into());
            }
            if ts {
                issues.push("forbidden: type system on a printed part".into());
            }
        }
        _ => {
            if theme_count < 1 {
                issues.push("missing themes".into());
            }
            if part_count < 2 {
                issues.push(format!("needs at least 2 parts, found {part_count}"));
            }
            if make_count < 2 {
                issues.push("missing build steps".into());
            }
            if matches!(kind.as_str(), "print" | "object" | "interior") && ts {
                issues.push("forbidden: type system on a non-software build".into());
            }
        }
    }
    issues
}

/// One brief's wording, reduced to subject words. Titles and theme names are the
/// part a reader recognizes as "the same idea again", so they carry the check.
#[derive(Clone)]
pub struct Recent {
    pub title: String,
    pub tokens: HashSet<String>,
}

pub fn recent(conn: &Connection, limit: usize) -> Vec<Recent> {
    let rows = vault::fetch_rows(
        conn,
        "SELECT result FROM inspire_jobs WHERE state='done' AND result!= '' \
         ORDER BY updated_at DESC LIMIT ?",
        &[json!(limit.max(1) as i64)],
    );
    let mut out: Vec<Recent> = Vec::new();
    for row in rows {
        let Ok(result) = serde_json::from_str::<Value>(
            row.get("result").and_then(|v| v.as_str()).unwrap_or("{}"),
        ) else {
            continue;
        };
        let brief = result.get("brief").unwrap_or(&Value::Null);
        if brief.is_null() {
            continue;
        }
        let title = text_at(brief, "title");
        let mut text = String::new();
        text.push_str(&title);
        text.push(' ');
        text.push_str(&text_at(brief, "one_liner"));
        for theme in arr_at(brief, &["themes"]) {
            if let Some(name) = theme.get("name").and_then(|v| v.as_str()) {
                text.push(' ');
                text.push_str(name);
            }
        }
        if let Some(obj) = brief.get("build").and_then(|v| v.get("shape")).and_then(|v| v.as_str()) {
            text.push(' ');
            text.push_str(obj);
        }
        let tokens: HashSet<String> = lower_words(&text).into_iter().collect();
        if tokens.is_empty() {
            continue;
        }
        out.push(Recent { title, tokens });
    }
    out
}

/// Highest Jaccard overlap against the recent briefs, plus the titles of the
/// briefs it collides with.
pub fn overlap(brief: &Value, recent: &[Recent]) -> (f64, Vec<String>) {
    let mut text = String::new();
    text.push_str(&text_at(brief, "title"));
    text.push(' ');
    text.push_str(&text_at(brief, "one_liner"));
    for theme in arr_at(brief, &["themes"]) {
        if let Some(name) = theme.get("name").and_then(|v| v.as_str()) {
            text.push(' ');
            text.push_str(name);
        }
    }
    let tokens: HashSet<String> = lower_words(&text).into_iter().collect();
    if tokens.is_empty() {
        return (0.0, Vec::new());
    }
    let mut best = 0.0f64;
    let mut hits: Vec<String> = Vec::new();
    for r in recent {
        let shared = tokens.intersection(&r.tokens).count() as f64;
        if shared == 0.0 {
            continue;
        }
        let union = tokens.union(&r.tokens).count() as f64;
        let score = if union == 0.0 { 0.0 } else { shared / union };
        if score > best {
            best = score;
        }
        if score >= 0.40 && !hits.contains(&r.title) {
            hits.push(r.title.clone());
        }
    }
    hits.truncate(5);
    (best, hits)
}

/// The corrective instruction handed back to the model for the single retry.
pub fn correction(issues: &[String], repeated: &[String]) -> String {
    let mut out = String::new();
    if !issues.is_empty() {
        out.push_str("This brief violates its kind contract. Fix every line, keep the schema:\n");
        for i in issues {
            out.push_str(&format!("- {i}\n"));
        }
    }
    if !repeated.is_empty() {
        out.push_str("This brief restates a recent one. Change the subject, the palette family and the structure. Do not repeat:\n");
        for t in repeated {
            out.push_str(&format!("- {t}\n"));
        }
    }
    if !out.is_empty() {
        out.push_str("Return the corrected JSON only.");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn brief(kind: &str) -> Value {
        json!({
            "kind": kind,
            "title": "cow phone",
            "one_liner": "A handset that moos when a call is missed.",
            "themes": [{"name": "cast aluminium shell", "why": "holds the speaker ring", "refs": ["r0"]}],
            "palette": [
                {"hex": "#12100f", "role": "background"},
                {"hex": "#e8e2d8", "role": "surface"},
                {"hex": "#8a2c2c", "role": "primary"},
                {"hex": "#2b2b2b", "role": "ink"}
            ],
            "type_system": {"families": [{"family": "Söhne", "role": "body"}], "scale_note": "one size"},
            "build": {
                "shape": "A wall handset whose ringer is a servo-driven rubber horn, one call per hour.",
                "parts": [
                    {"name": "horn", "what": "80mm rubber horn, 3mm wall", "refs": ["r0"]},
                    {"name": "servo", "what": "SG90 at 5V, 200ms strike", "refs": ["r1"]},
                    {"name": "shell", "what": "2mm cast aluminium shell", "refs": ["r2"]}
                ]
            },
            "make": [
                {"step": "cast the shell", "detail": "80mm horn, 3mm wall"},
                {"step": "fit the servo", "detail": "SG90 at 5V"},
                {"step": "wire the driver", "detail": "12V rail, 500mA"},
                {"step": "flash the sketch", "detail": "ESP32, one call per hour"}
            ],
            "build_prompt": "Build a wall-mounted cow phone. ".repeat(8)
        })
    }

    #[test]
    fn website_brief_passes() {
        assert!(validate(&brief("website"), "website").is_empty());
    }

    #[test]
    fn electronics_forbids_a_type_system() {
        let issues = validate(&brief("electronics"), "electronics");
        assert!(issues.iter().any(|i| i.contains("type system")), "{issues:?}");
        assert!(issues.iter().any(|i| i.contains("pin table")), "{issues:?}");
    }

    #[test]
    fn game_needs_a_loop_and_a_premise() {
        let b = json!({"kind": "game", "title": "x", "one_liner": "y", "themes": [], "build": {"shape": "", "parts": []}});
        let issues = validate(&b, "game");
        assert!(issues.iter().any(|i| i.contains("core loop")), "{issues:?}");
        assert!(issues.iter().any(|i| i.contains("plot")), "{issues:?}");
    }

    #[test]
    fn overlap_reads_repeated_wording() {
        let r = Recent {
            title: "cow phone".into(),
            tokens: lower_words("cow phone handset aluminium horn missed call").into_iter().collect(),
        };
        let (score, hits) = overlap(&brief("website"), &[r]);
        assert!(score > 0.15, "score {score}");
        assert!(!hits.is_empty() || score > 0.0);
    }
}
