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
