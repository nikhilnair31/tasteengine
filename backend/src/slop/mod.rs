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
           test: |_raw, low| count_any(low, &["seamless", "robust", "cutting-edge", "empower", "elevate", "unlock", "supercharge", "streamline", "world-class", "enterprise-grade", "next-generation", "next-gen", "game-changer", "revolutionary", "state-of-the-art"]) >= 2 },
    Rule { id: "purple-blue", label: "violet-to-blue gradient palette", weight: 6,
           test: |_raw, low| has_ai_palette(low) },
    // Rules below follow the detector catalog published by pbakaus/impeccable
    // (Apache-2.0); same names where the check is pure markup/CSS.
    Rule { id: "side-tab", label: "accent bar down one side of a rounded box", weight: 5,
           test: |_raw, low| low.contains("border-radius") && matches(rx::SIDE_TAB, low) },
    Rule { id: "accent-border-rounded", label: "thick accent border on a rounded element", weight: 4,
           test: |_raw, low| low.contains("border-radius") && matches(rx::THICK_BORDER, low) },
    Rule { id: "overused-font", label: "overused font such as Inter, Roboto or Geist", weight: 4,
           test: |_raw, low| matches(rx::OVERUSED_FONT, low) },
    Rule { id: "cream-palette", label: "warm cream or beige page background", weight: 4,
           test: |_raw, low| low.contains("background") && matches(rx::CREAM_HEX, low) },
    Rule { id: "bounce-easing", label: "bounce or elastic easing", weight: 4,
           test: |_raw, low| matches(rx::BOUNCE, low) },
    Rule { id: "blinking-cursor", label: "decorative blinking cursor", weight: 4,
           test: |_raw, low| (low.contains("animation") || low.contains("@keyframes")) && matches(rx::BLINK, low) },
    Rule { id: "marquee", label: "auto-scrolling marquee", weight: 4,
           test: |_raw, low| low.contains("marquee") || (low.contains("@keyframes") && low.contains("infinite") && low.contains("translatex")) },
    Rule { id: "pulsing-dot", label: "pulsing status dot", weight: 3,
           test: |_raw, low| (low.contains("animation") || low.contains("@keyframes")) && matches(rx::PULSE, low) },
    Rule { id: "em-dash-overuse", label: "em-dash saturation in body copy", weight: 3,
           test: |raw, _low| count_occurrences(raw, "\u{2014}") >= 8 },
    Rule { id: "negative-tracking", label: "crushed letter spacing", weight: 3,
           test: |_raw, low| matches(rx::NEG_TRACKING, low) },
    Rule { id: "repeating-stripes", label: "repeating-gradient stripes", weight: 4,
           test: |_raw, low| low.contains("repeating-linear-gradient") },
    Rule { id: "grid-background", label: "decorative grid-line background", weight: 4,
           test: |_raw, low| low.contains("background") && low.contains("1px") && count_occurrences(low, "linear-gradient(") >= 2 },
    Rule { id: "hairline-wide-shadow", label: "hairline border with a wide shadow", weight: 4,
           test: |_raw, low| matches(rx::HAIRLINE_BORDER, low) && matches(rx::WIDE_SHADOW, low) },
    Rule { id: "tiny-text", label: "body text below 12px", weight: 4,
           test: |_raw, low| matches(rx::TINY_FONT, low) },
    Rule { id: "tight-leading", label: "line height below 1.3", weight: 4,
           test: |_raw, low| matches(rx::TIGHT_LEADING, low) },
    Rule { id: "skipped-heading", label: "heading level skipped", weight: 3,
           test: |raw, _low| heading_skips(raw) },
    Rule { id: "justified-text", label: "justified body text", weight: 3,
           test: |_raw, low| matches(rx::JUSTIFY, low) },
    Rule { id: "broken-image", label: "broken or placeholder image", weight: 4,
           test: |_raw, low| low.contains("src=\"\"") || low.contains("src=''") || low.contains("src=\"#\"") || low.contains("src=\"placeholder") || low.contains("src='/placeholder") },
    Rule { id: "kicker-above-heading", label: "kicker label above the headline", weight: 4,
           test: |raw, _low| has_kicker_above_h1(raw) },
];

/// Compiled detector patterns. Regex literals here must stay look-around free
/// (the `regex` crate has no lookahead) and are compiled once per process.
mod rx {
    #![allow(non_snake_case)]
    use regex::Regex;
    use std::sync::OnceLock;

    macro_rules! pattern {
        ($name:ident, $re:expr) => {
            pub fn $name() -> &'static Regex {
                static R: OnceLock<Regex> = OnceLock::new();
                R.get_or_init(|| Regex::new($re).expect("slop rule regex"))
            }
        };
    }

    pattern!(SIDE_TAB, r"border-(left|right)\s*:\s*[3-9]px");
    pattern!(THICK_BORDER, r"border\s*:\s*[2-9]px");
    pattern!(OVERUSED_FONT, r"font-family\s*:[^;{}]*\b(inter|roboto|fraunces|geist|plus jakarta|space grotesk)\b");
    pattern!(CREAM_HEX, r"#(faf7f2|fdf6ec|f7f3ea|faf6f0|f5efe6|efe9dd|f9f5f0|fff8f0|faf9f5|fbf7f0|f6f1e7)");
    pattern!(BOUNCE, r"cubic-bezier\(\s*[0-9.]+\s*,\s*-[0-9.]+|animation(-name)?\s*:[^;{}]*\b(bounce|elastic)\b|ease-in-elastic");
    pattern!(BLINK, r"@keyframes\s+blink|animation(-name)?\s*:[^;{}]*\bblink\b");
    pattern!(PULSE, r"\bpulse\b|@keyframes\s+pulse");
    pattern!(NEG_TRACKING, r"letter-spacing\s*:\s*(-0?\.0[3-9]|-0?\.[1-9]|-[0-9]+(\.[0-9]+)?em)");
    pattern!(HAIRLINE_BORDER, r"border\s*:\s*1px\s+solid");
    pattern!(WIDE_SHADOW, r"box-shadow\s*:[^;{}]*[0-9]{2}px");
    pattern!(TINY_FONT, r"font-size\s*:\s*([0-9]|1[01])(\.[0-9]+)?px");
    pattern!(TIGHT_LEADING, r"line-height\s*:\s*(1\.[0-2][0-9]*|0\.[0-9]+)");
    pattern!(JUSTIFY, r"text-align\s*:\s*justify");
}

fn matches(re: fn() -> &'static regex::Regex, low: &str) -> bool {
    re().is_match(low)
}

/// Heading levels should not skip: h1 then h3 with no h2 breaks screen-reader
/// navigation. Scans opening h1..h6 tags in document order.
fn heading_skips(raw: &str) -> bool {
    let low = raw.to_lowercase();
    let bytes = low.as_bytes();
    let mut prev = 0u8;
    let mut i = 0usize;
    while i + 2 < bytes.len() {
        if bytes[i] == b'<' && bytes[i + 1] == b'h' && (b'1'..=b'6').contains(&bytes[i + 2]) {
            // an opening tag ends in '>'; a closing tag </hN> has '/' before 'h'
            let is_close = i > 0 && bytes[i - 1] == b'/';
            if !is_close {
                let lvl = bytes[i + 2] - b'0';
                if prev != 0 && lvl > prev + 1 {
                    return true;
                }
                prev = lvl;
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    false
}

/// A tiny all-caps label sitting directly above the first h1.
fn has_kicker_above_h1(raw: &str) -> bool {
    // find the first <h1 in the original text (case-insensitive on the tag only)
    // so the label's own letter case survives: lowercase the tail would make
    // every label look lowercase.
    let b = raw.as_bytes();
    let mut pos = None;
    let mut i = 0usize;
    while i + 3 < b.len() {
        if b[i] == b'<' && (b[i + 1] == b'h' || b[i + 1] == b'H') && b[i + 2] == b'1' {
            pos = Some(i);
            break;
        }
        i += 1;
    }
    let Some(i) = pos else { return false };
    let before = &raw[..i];
    let tail = if before.len() > 240 {
        let mut start = before.len() - 240;
        // don't split a UTF-8 code point
        while start < before.len() && !before.is_char_boundary(start) {
            start += 1;
        }
        &before[start..]
    } else {
        before
    };
    let text = strip_tags(tail);
    let t = text.trim();
    if t.is_empty() || t.chars().count() > 48 {
        return false;
    }
    let letters = t.chars().filter(|c| c.is_alphabetic()).count();
    letters >= 3 && t.to_uppercase() == t
}

fn strip_tags(s: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out
}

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

    // a line that only names a vibe ("sleek and modern") cannot be built from:
    // every theme, part and step must carry a number, a name or a ref id
    let vague = vague_line_count(brief);
    push(
        "adjective-only",
        "lines that name a vibe and nothing buildable",
        6,
        vague >= 2,
    );
    push(
        "ungrounded",
        "themes or parts with no reference id",
        4,
        ungrounded_section(brief, "themes") || ungrounded_section(brief, "parts"),
    );

    let pct = if cap == 0 { 0 } else { (total * 100 / cap).min(100) };
    let mut out = json!({
        "score": pct,
        "band": band_for(pct as i64),
        "fired": fired,
        "rules": 9,
        "kind": "brief",
        "vague_lines": vague,
    });
    if markup {
        let html = score(prompt);
        out.as_object_mut()
            .unwrap()
            .insert("html".into(), html);
    }
    out
}

/// Words that describe a mood and specify nothing. A line built only from these
/// (plus glue words) tells a builder nothing it can act on.
const VAGUE_WORDS: &[&str] = &[
    "sleek", "modern", "minimal", "bold", "clean", "elegant", "striking", "playful",
    "warm", "cool", "dark", "light", "refined", "organic", "geometric", "industrial",
    "cozy", "soft", "flat", "matte", "glossy", "neutral", "vibrant", "muted",
    "timeless", "premium", "futuristic", "retro", "raw", "grunge", "airy", "compact",
    "dense", "simple", "subtle", "quiet", "tactile", "cinematic", "editorial",
    "brutalist", "aesthetic", "vibe", "feel", "look", "style", "energy", "mood",
];

const GLUE_WORDS: &[&str] = &[
    "a", "an", "the", "and", "or", "of", "for", "with", "to", "in", "on", "at", "by",
    "from", "is", "are", "it", "its", "this", "that", "your", "very", "more", "most",
    "as", "into", "than", "then", "but", "not", "no", "all", "one", "two", "up", "out",
    "over", "under", "so", "be", "that",
];

fn words_of(line: &str) -> Vec<String> {
    line.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '-' && c != '_')
        .filter(|w| !w.is_empty())
        .map(|w| w.to_string())
        .collect()
}

/// A ref token ("r3") or any digit makes a line concrete.
fn has_number_or_ref(line: &str) -> bool {
    if line.chars().any(|c| c.is_ascii_digit()) {
        return true;
    }
    words_of(line).iter().any(|w| {
        w.len() >= 2 && w.starts_with('r') && w[1..].chars().all(|c| c.is_ascii_digit())
    })
}

/// True when the line is only mood words and glue: "sleek modern minimal".
fn is_vague_line(line: &str) -> bool {
    let words = words_of(line);
    if words.len() < 2 || has_number_or_ref(line) {
        return false;
    }
    let mut vague_seen = false;
    for w in &words {
        if VAGUE_WORDS.contains(&w.as_str()) {
            vague_seen = true;
        } else if !GLUE_WORDS.contains(&w.as_str()) {
            // a real noun, a dimension, a material — the line is buildable
            return false;
        }
    }
    vague_seen
}

fn vague_line_count(brief: &Value) -> i64 {
    let mut n = 0i64;
    let mut check = |line: &str| {
        if is_vague_line(line) {
            n += 1;
        }
    };
    if let Some(themes) = brief.get("themes").and_then(|v| v.as_array()) {
        for t in themes {
            for key in ["name", "why"] {
                if let Some(s) = t.get(key).and_then(|v| v.as_str()) {
                    check(s);
                }
            }
        }
    }
    if let Some(parts) = brief.get("build").and_then(|v| v.get("parts")).and_then(|v| v.as_array()) {
        for p in parts {
            if let Some(s) = p.get("what").and_then(|v| v.as_str()) {
                check(s);
            }
        }
    }
    if let Some(make) = brief.get("make").and_then(|v| v.as_array()) {
        for m in make {
            for key in ["step", "detail"] {
                if let Some(s) = m.get(key).and_then(|v| v.as_str()) {
                    check(s);
                }
            }
        }
    }
    n
}

/// True when a section exists but none of its entries cite a ref id.
fn ungrounded_section(brief: &Value, key: &str) -> bool {
    let arr = if key == "parts" {
        brief.get("build").and_then(|v| v.get("parts")).and_then(|v| v.as_array())
    } else {
        brief.get("themes").and_then(|v| v.as_array())
    };
    let Some(arr) = arr else { return false };
    if arr.is_empty() {
        return false;
    }
    arr.iter().all(|e| {
        e.get("refs")
            .and_then(|v| v.as_array())
            .map(|r| r.is_empty())
            .unwrap_or(true)
            && e.get("ref").is_none()
    })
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
          <div>THE SYSTEM</div>
          <h1>Build <em>faster</em> ships</h1>
          <h3>Step one</h3>
          <style>body{background:#faf7f2;font-family:Inter,sans-serif;font-size:11px;line-height:1.1}
          .hero{background:radial-gradient(#7c3aed,#3b82f6);filter:blur(60px)}
          .b{border-radius:999px}.c{border-radius:999px}.d{border-radius:999px}
          .g{backdrop-filter:blur(8px)}.u{text-transform:uppercase}
          .v{text-transform:uppercase}.w{text-transform:uppercase}
          .k{border-left:4px solid #7c3aed;border-radius:12px;letter-spacing:-0.05em}
          .m{border:1px solid #ddd;box-shadow:0 0 40px rgba(0,0,0,.2);text-align:justify}
          .n{animation: blink 1s infinite;transition: all .3s cubic-bezier(0.68, -0.55, 0.27, 1.55)}
          .p{background-image:linear-gradient(#eee 1px,transparent 1px),linear-gradient(90deg,#eee 1px,transparent 1px)}
          .q{background:repeating-linear-gradient(#eee 0 1px,#fff 1px 8px);animation:pulse 2s infinite}</style>
          <a>&rarr;</a><a>&rarr;</a><a>&rarr;</a>
          <img src="">
          <p>Seamless and robust — streamlines the workflow — world-class craft — enterprise-grade — next-generation — game-changer — revolutionary — state-of-the-art.</p></body></html>"#);
        assert!(v["score"].as_i64().unwrap() > 40, "got {}", v["score"]);
        assert!(!v["fired"].as_array().unwrap().is_empty());
    }

    fn ids(v: &Value) -> Vec<String> {
        v["fired"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap_or("").to_string())
            .collect()
    }

    #[test]
    fn impeccable_derived_rules_fire_on_their_own_tells() {
        let cases: &[(&str, &str)] = &[
            ("side-tab", r#"<style>.a{border-left:4px solid red;border-radius:8px}</style>"#),
            ("overused-font", r#"<style>.a{font-family:Inter,system-ui}</style>"#),
            ("cream-palette", r#"<style>body{background:#faf7f2}</style>"#),
            ("bounce-easing", r#"<style>.a{transition:all .3s cubic-bezier(0.68, -0.55, 0.27, 1.55)}</style>"#),
            ("blinking-cursor", r#"<style>.a{animation: blink 1s step-end infinite}</style>"#),
            ("marquee", r#"<style>.m{animation: slide 2s linear infinite}@keyframes slide{to{transform:translateX(-100%)}}</style>"#),
            ("em-dash-overuse", "a — b — c — d — e — f — g — h — i"),
            ("negative-tracking", r#"<style>.a{letter-spacing:-0.05em}</style>"#),
            ("repeating-stripes", r#"<style>.a{background:repeating-linear-gradient(#eee 0 1px,#fff 1px 8px)}</style>"#),
            ("grid-background", r#"<style>.a{background-image:linear-gradient(#eee 1px,transparent 1px),linear-gradient(90deg,#eee 1px,transparent 1px)}</style>"#),
            ("tiny-text", r#"<style>p{font-size:11px}</style>"#),
            ("tight-leading", r#"<style>p{line-height:1.15}</style>"#),
            ("skipped-heading", "<h1>One</h1><h3>Three</h3>"),
            ("justified-text", r#"<style>p{text-align:justify}</style>"#),
            ("broken-image", r#"<img src="">"#),
            ("kicker-above-heading", r#"<div class="k">THE SYSTEM</div><h1>Hello</h1>"#),
        ];
        for (id, html) in cases {
            let got = ids(&score(html));
            assert!(got.contains(&id.to_string()), "expected {} in {:?}", id, got);
        }
    }

    #[test]
    fn plain_markup_does_not_fire_rule_parsing_noise() {
        let got = ids(&score("<section><div>Intro text</div><h1>Dive log</h1><h2>Day one</h2><p>Six dives — one tank.</p><img src=\"/a.jpg\"></section>"));
        assert!(got.is_empty(), "unexpected {:?}", got);
    }

    /// A brief whose lines only name a mood, and whose themes cite no ref, must
    /// fire both of the per-line rules. This is the shape a model drifts into
    /// when it has nothing concrete to say.
    #[test]
    fn vague_brief_fires_adjective_and_ungrounded() {
        let brief = json!({
            "themes": [
                {"name": "sleek modern minimal", "why": "clean and bold"},
                {"name": "warm and organic", "why": "soft and quiet"}
            ],
            "make": [
                {"step": "keep it elegant", "detail": "refined and premium"}
            ]
        });
        let v = score_brief(&brief);
        let fired: Vec<String> = v["fired"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap_or("").to_string())
            .collect();
        assert!(fired.contains(&"adjective-only".to_string()), "fired {:?}", fired);
        assert!(fired.contains(&"ungrounded".to_string()), "fired {:?}", fired);
        assert!(v["vague_lines"].as_i64().unwrap() >= 2);
    }

    /// The same brief written the way the prompt asks for: a name, a number, a
    /// ref id. Neither rule may fire on it.
    #[test]
    fn concrete_brief_does_not_fire_line_rules() {
        let brief = json!({
            "themes": [
                {"name": "crimson eggshell over charcoal", "why": "two-tone shell, r3", "refs": ["r3"]},
                {"name": "3mm exposed screws at the corners", "why": "serviceable panel", "refs": ["r7"]}
            ],
            "build": {"parts": [
                {"what": "ABS case, 180x110x40mm", "refs": ["r7"]}
            ]},
            "make": [
                {"step": "1: sand to 400 grit", "detail": "flat matte finish"}
            ]
        });
        let v = score_brief(&brief);
        let fired: Vec<String> = v["fired"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap_or("").to_string())
            .collect();
        assert!(!fired.contains(&"adjective-only".to_string()), "fired {:?}", fired);
        assert!(!fired.contains(&"ungrounded".to_string()), "fired {:?}", fired);
    }
}
