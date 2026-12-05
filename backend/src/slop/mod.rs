//! Slop score: named AI-made design features, counted in markup.
//!
//! The feature list follows the published AI-slop dimensions from Contra
//! Labs' Frontier Design Benchmark. Each rule is a name plus a check, so the
//! UI can say which rule fired instead of showing a bare number.
//!
//! This module is pure: it takes a string and returns a score. No network, no
//! model, no database.

use serde_json::{json, Value};

struct Rule {
    id: &'static str,
    label: &'static str,
    weight: i32,
    test: fn(&str, &str) -> bool,
}

/// Rules are grouped the way the benchmark groups them: labels, typography,
/// layout, surfaces, repeated components, copy.
const RULES: &[Rule] = &[
    Rule { id: "label-eyebrow", label: "all-caps label above every heading", weight: 8,
           test: |_raw, low| count_occurrences(low, r#"class="eyebrow"#) >= 2 },
    Rule { id: "italic-headline", label: "one italic or serif word inside the headline", weight: 8,
           test: |raw, _low| has_italic_word_in_heading(raw) },
    Rule { id: "hero-glow", label: "blurred glow behind the hero", weight: 7,
           test: |_raw, low| low.contains("radial-gradient") && (low.contains("blur(") || low.contains("backdrop-filter")) },
    Rule { id: "arrow-every-link", label: "arrow glyph on every button or link", weight: 6,
           test: |_raw, low| count_occurrences(low, "\u{2192}") + count_occurrences(low, "&rarr;") + count_occurrences(low, "\u{203a}") >= 3 },
    Rule { id: "card-everything", label: "everything wrapped in a card", weight: 6,
           test: |_raw, low| count_occurrences(low, "border-radius") >= 8 },
    Rule { id: "gradient-text", label: "gradient-filled headline text", weight: 7,
           test: |_raw, low| low.contains("background-clip") && (low.contains("text") || low.contains("-webkit")) && low.contains("linear-gradient") },
    Rule { id: "number-sections", label: "numbered section headings", weight: 5,
           test: |_raw, low| count_occurrences(low, ">01<") + count_occurrences(low, ">02<") + count_occurrences(low, ">03<") >= 2 },
    Rule { id: "tiny-caps-ui", label: "tiny all-caps interface labels", weight: 5,
           test: |_raw, low| count_occurrences(low, "text-transform:uppercase") + count_occurrences(low, "text-transform: uppercase") >= 3 },
    Rule { id: "pill-buttons", label: "pill-shaped buttons everywhere", weight: 4,
           test: |_raw, low| count_occurrences(low, "border-radius:999") + count_occurrences(low, "border-radius: 999") + count_occurrences(low, "border-radius:100") >= 2 },
    Rule { id: "glass-blur", label: "frosted glass panels", weight: 6,
           test: |_raw, low| low.contains("backdrop-filter") },
    Rule { id: "three-icons", label: "three identical icon-plus-text feature rows", weight: 5,
           test: |_raw, low| count_occurrences(low, "feature") >= 3 },
    Rule { id: "emoji-decor", label: "emoji used as interface decoration", weight: 5,
           test: |_raw, low| count_emoji(low) >= 4 },
    Rule { id: "trust-logos", label: "row of greyed-out customer logos", weight: 4,
           test: |_raw, low| low.contains("logo") && (low.contains("grayscale") || low.contains("opacity")) },
    Rule { id: "filler-copy", label: "filler copy such as seamless, robust, cutting-edge", weight: 5,
           test: |_raw, low| count_any(low, &["seamless", "robust", "cutting-edge", "empower", "elevate", "unlock", "supercharge"]) >= 2 },
    Rule { id: "purple-blue", label: "violet-to-blue gradient palette", weight: 6,
           test: |_raw, low| has_ai_palette(low) },
];

fn band_for(pct: i64) -> &'static str {
    match pct {
        0..=10 => "human-looking",
        11..=30 => "mild",
        31..=60 => "obvious",
        _ => "template",
    }
}

fn count_occurrences(hay: &str, needle: &str) -> i32 {
    if needle.is_empty() { return 0; }
    hay.matches(needle).count() as i32
}

fn count_any(hay: &str, needles: &[&str]) -> i32 {
    needles.iter().map(|n| count_occurrences(hay, n)).sum()
}

fn count_emoji(s: &str) -> i32 {
    s.chars().filter(|c| (*c as u32) >= 0x1F300).count() as i32
}

/// True when a heading tag contains an em or i element, which is the tell
/// "one italic word in the headline".
fn has_italic_word_in_heading(raw: &str) -> bool {
    let low = raw.to_lowercase();
    let mut rest = low.as_str();
    while let Some(i) = rest.find("<h1") {
        rest = &rest[i..];
        let end = rest.find("</h1>").unwrap_or(rest.len());
        let block = &rest[..end];
        if block.contains("<em") || block.contains("<i>") || block.contains("<i ") {
            return true;
        }
        rest = &rest[end.min(rest.len())..];
        if rest.is_empty() { break; }
    }
    false
}

/// Violet and blue landing pages are the most common model default. Detect the
/// hex families rather than exact values.
fn has_ai_palette(low: &str) -> bool {
    let violet = ["#7c3aed", "#8b5cf6", "#a855f7", "#6366f1", "#9333ea", "#6d28d9"];
    let blue = ["#3b82f6", "#2563eb", "#0ea5e9", "#38bdf8", "#4f46e5"];
    let v = violet.iter().any(|c| low.contains(c));
    let b = blue.iter().any(|c| low.contains(c));
    v && b
}

/// Scores a page. Returns 0..100 and the list of rules that fired.
pub fn score(html: &str) -> Value {
    let low = html.to_lowercase();
    let mut total = 0i32;
    let mut cap = 0i32;
    let mut fired = Vec::new();
    for r in RULES {
        cap += r.weight;
        if (r.test)(html, &low) {
            total += r.weight;
            fired.push(json!({ "id": r.id, "label": r.label, "weight": r.weight }));
        }
    }
    let pct = if cap == 0 { 0 } else { (total * 100 / cap).min(100) };
    json!({
        "score": pct,
        "fired": fired,
        "rules": RULES.len(),
        "band": band_for(pct as i64),
    })
}

/// Scores a build brief. Same idea as `score`, but the checks read the brief's
/// own fields instead of markup: the palette, the surface language, filler copy,
/// emoji decoration, all-caps eyebrows, and whether the build prompt is specific
/// enough to hand to an agent. If the prompt carries markup, that markup is
/// scored with the HTML rules too.
pub fn score_brief(brief: &Value) -> Value {
    let mut blob = String::new();
    collect_strings(brief, &mut blob);
    let low = blob.to_lowercase();

    let mut total = 0i32;
    let mut cap = 0i32;
    let mut fired = Vec::new();
    let mut push = |id: &str, label: &str, weight: i32, hit: bool| {
        cap += weight;
        if hit {
            total += weight;
            fired.push(json!({ "id": id, "label": label, "weight": weight }));
        }
    };

    // violet-to-blue defaults are the single loudest model tell in a suggestion
    let palette_hexes: String = brief
        .get("palette")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|s| s.get("hex").and_then(|h| h.as_str()))
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase()
        })
        .unwrap_or_default();
    push(
        "ai-palette",
        "violet-to-blue default palette",
        6,
        !palette_hexes.is_empty() && has_ai_palette(&palette_hexes),
    );
    push(
        "soft-surface",
        "gradient, glow, glass or blur surface suggestion",
        5,
        count_any(&low, &["gradient", "glow", "glassmorph", "frosted", "backdrop-filter", "neon"]) >= 1,
    );
    push(
        "filler-copy",
        "filler copy such as seamless, robust, elevate, unlock",
        5,
        count_any(&low, &["seamless", "robust", "cutting-edge", "empower", "elevate", "unlock", "supercharge", "effortless"]) >= 2,
    );
    push(
        "emoji-decor",
        "emoji used as interface decoration",
        4,
        count_emoji(&blob) >= 2,
    );
    push(
        "caps-eyebrow",
        "all-caps eyebrow labels",
        4,
        has_caps_label(brief),
    );
    let prompt = brief.get("build_prompt").and_then(|v| v.as_str()).unwrap_or("");
    push(
        "thin-prompt",
        "build prompt too thin to hand to an agent",
        5,
        !prompt.is_empty() && prompt.trim().len() < 200,
    );
    let markup = prompt.contains('<') && prompt.contains('>');
    push(
        "inline-css-slop",
        "markup in the prompt carries slop patterns",
        6,
        markup && score(prompt).get("score").and_then(|v| v.as_i64()).unwrap_or(0) >= 20,
    );

    let pct = if cap == 0 { 0 } else { (total * 100 / cap).min(100) };
    let mut out = json!({
        "score": pct,
        "band": band_for(pct as i64),
        "fired": fired,
        "rules": 7,
        "kind": "brief",
    });
    if markup {
        let html = score(prompt);
        out.as_object_mut()
            .unwrap()
            .insert("html".into(), html);
    }
    out
}

fn collect_strings(v: &Value, out: &mut String) {
    match v {
        Value::String(s) => {
            out.push_str(s);
            out.push('\n');
        }
        Value::Array(a) => a.iter().for_each(|x| collect_strings(x, out)),
        Value::Object(o) => {
            for (k, x) in o {
                // skip reference plumbing, it is not authored copy
                if ["hex", "id", "thumb", "b64", "ref", "url"].contains(&k.as_str()) {
                    continue;
                }
                collect_strings(x, out);
            }
        }
        _ => {}
    }
}

/// True when any eyebrow-ish label (kind, theme name, part name) is fully
/// uppercase: "PRODUCT", "KIT", "THE SYSTEM".
fn has_caps_label(brief: &Value) -> bool {
    fn caps(s: &str) -> bool {
        let letters = s.chars().filter(|c| c.is_alphabetic()).count();
        letters >= 3 && s == s.to_uppercase() && s.chars().any(|c| c.is_alphabetic())
    }
    let mut labels: Vec<String> = Vec::new();
    if let Some(k) = brief.get("kind").and_then(|v| v.as_str()) {
        labels.push(k.to_string());
    }
    for key in ["themes", "parts"] {
        if let Some(a) = brief.get(key).and_then(|v| v.as_array()) {
            for o in a {
                if let Some(n) = o.get("name").and_then(|v| v.as_str()) {
                    labels.push(n.to_string());
                }
            }
        }
    }
    labels.iter().any(|l| caps(l.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_page_scores_low() {
        let v = score("<html><body><h1>Dive log</h1><p>Six dives, one tank.</p></body></html>");
        assert!(v["score"].as_i64().unwrap() < 15);
    }

    #[test]
    fn slop_page_scores_high() {
        let v = score(r#"<html><body>
          <div class="eyebrow">PRODUCT</div><div class="eyebrow">FEATURES</div>
          <h1>Build <em>faster</em> ships</h1>
          <style>.hero{background:radial-gradient(#7c3aed,#3b82f6);filter:blur(60px)}
          .b{border-radius:999px}.c{border-radius:999px}.d{border-radius:999px}
          .g{backdrop-filter:blur(8px)}.u{text-transform:uppercase}
          .v{text-transform:uppercase}.w{text-transform:uppercase}</style>
          <a>&rarr;</a><a>&rarr;</a><a>&rarr;</a>
          <p>Seamless and robust. Elevate your unlock.</p></body></html>"#);
        assert!(v["score"].as_i64().unwrap() > 40, "got {}", v["score"]);
        assert!(!v["fired"].as_array().unwrap().is_empty());
    }
}
