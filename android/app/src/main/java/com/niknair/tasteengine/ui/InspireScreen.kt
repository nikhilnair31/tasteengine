package com.niknair.tasteengine.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material3.Icon
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.niknair.tasteengine.LocalTaste
import com.niknair.tasteengine.AppFont
import com.niknair.tasteengine.net.Api
import com.niknair.tasteengine.net.Brief
import com.niknair.tasteengine.vm.VaultVm
import com.niknair.tasteengine.vm.RecentBrief
import kotlinx.coroutines.launch

/**
 * Inspire: ask for an idea, or press suggest and let the vault answer.
 * One input, one brief. No build-type picker.
 */
@Composable
fun InspireScreen(vm: VaultVm, openDetail: (String) -> Unit) {
    val t = LocalTaste.current
    val focus = LocalFocusManager.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var ask by remember { mutableStateOf(vm.briefAbout) }
    val brief = vm.brief

    LaunchedEffect(brief) {
        if (brief == null) vm.loadRecentBriefs()
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(t.field)
            .statusBarsPadding(),
    ) {
        // no tab label up top: the other tabs do not carry one either, and the
        // prompt bar belongs at the bottom with every other control
        BriefBody(
            brief = brief,
            about = vm.briefAbout,
            loading = brief == null && vm.briefLoading,
            recent = vm.recentBriefs,
            onOpenRecent = vm::openBriefJob,
            openDetail = openDetail,
            onCopyPrompt = {
                scope.launch {
                    val md = vm.briefMarkdown()
                    val body = md.ifBlank { promptOnly(brief) }
                    if (body.isNotBlank()) {
                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cm.setPrimaryClip(ClipData.newPlainText("build brief", body))
                        Toast.makeText(context, "brief copied", Toast.LENGTH_SHORT).show()
                    }
                }
            },
            modifier = Modifier.weight(1f),
        )

        Row(
            Modifier
                .fillMaxWidth()
                .height(BottomBarHeight)
                .background(t.surface)
                .padding(start = 10.dp, end = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SearchRow(
                value = ask,
                onValueChange = { ask = it },
                placeholder = "an idea, a project — or nothing",
                focused = false,
                onFocusChange = { },
                onSubmit = {
                    focus.clearFocus()
                    vm.runBrief(ask.trim())
                },
                onClear = { ask = "" },
                modifier = Modifier
                    .weight(1f)
                    .height(38.dp),
            )
            Spacer(Modifier.width(6.dp))
            // ONE go action: typed idea -> brief about it, empty -> vault picks
            ToolIcon(active = vm.briefLoading, onClick = {
                focus.clearFocus()
                vm.runBrief(ask.trim())
            }, desc = "go") {
                Icon(
                    Icons.AutoMirrored.Filled.ArrowForward,
                    contentDescription = null,
                    tint = if (vm.briefLoading) t.accentStrong else t.text,
                    modifier = Modifier.size(20.dp),
                )
            }
            if (vm.briefError != null) {
                ToolIcon(active = false, onClick = { vm.clearBrief(); ask = "" }, desc = "new") {
                    Text("x", color = t.muted, fontSize = 14.sp, fontFamily = AppFont)
                }
            }
        }
    }
}

private fun promptOnly(brief: Brief?): String = brief?.buildPrompt ?: ""

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BriefBody(
    brief: Brief?,
    about: String,
    loading: Boolean,
    recent: List<RecentBrief>,
    onOpenRecent: (String) -> Unit,
    openDetail: (String) -> Unit,
    onCopyPrompt: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = LocalTaste.current
    when {
        brief == null && !loading -> InspireGallery(
            recent = recent,
            onOpen = onOpenRecent,
            modifier = modifier.fillMaxSize(),
        )
        brief == null -> Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            PulseText(
                if (about.isBlank()) "picking from your vault…" else "mixing references for “$about”…",
                t.accentStrong,
            )
        }
        else -> LazyColumn(
            modifier = modifier.fillMaxWidth(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 28.dp),
        ) {
            item { BriefHead(brief, about) }
            if (brief.themes.isNotEmpty()) {
                item { BriefTitle("themes") }
                items(brief.themes.size) { i ->
                    val th = brief.themes[i]
                    BriefCard {
                        Text(th.name, color = t.accentStrong, fontSize = 14.sp, fontFamily = AppFont, fontWeight = FontWeight.Medium)
                        if (th.why.isNotEmpty()) {
                            Spacer(Modifier.height(3.dp))
                            Text(th.why, color = t.muted, fontSize = 12.sp, fontFamily = AppFont, lineHeight = 17.sp)
                        }
                    }
                }
            }
            if (brief.palette.isNotEmpty()) {
                item { BriefTitle("palette") }
                item { PaletteRow(brief) }
            }
            if (brief.families.isNotEmpty() || brief.scaleNote.isNotEmpty()) {
                item { BriefTitle("type") }
                items(brief.families.size) { i ->
                    val f = brief.families[i]
                    BriefCard {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(f.family, color = t.text, fontSize = 15.sp, fontFamily = AppFont, fontWeight = FontWeight.Medium)
                            Spacer(Modifier.width(8.dp))
                            Mark(f.role.ifEmpty { "body" }, color = t.muted)
                            if (f.match.isNotEmpty()) {
                                Spacer(Modifier.width(6.dp))
                                Mark(f.match, color = if (f.match == "observed") t.ok else t.muted)
                            }
                        }
                        if (f.why.isNotEmpty()) {
                            Spacer(Modifier.height(3.dp))
                            Text(f.why, color = t.muted, fontSize = 12.sp, fontFamily = AppFont, lineHeight = 17.sp)
                        }
                    }
                }
                if (brief.scaleNote.isNotEmpty()) {
                    item {
                        Text(
                            brief.scaleNote,
                            color = t.muted,
                            fontSize = 12.sp,
                            fontFamily = AppFont,
                            lineHeight = 17.sp,
                            modifier = Modifier.padding(top = 4.dp, bottom = 6.dp),
                        )
                    }
                }
            }
            if (brief.shape.isNotEmpty() || brief.parts.isNotEmpty()) {
                item { BriefTitle("build") }
                if (brief.shape.isNotEmpty()) {
                    item {
                        Text(
                            brief.shape,
                            color = t.text,
                            fontSize = 13.sp,
                            fontFamily = AppFont,
                            lineHeight = 19.sp,
                            modifier = Modifier.padding(bottom = 8.dp),
                        )
                    }
                }
                items(brief.parts.size) { i ->
                    val p = brief.parts[i]
                    BriefCard {
                        Text(p.name, color = t.accentStrong, fontSize = 13.sp, fontFamily = AppFont, fontWeight = FontWeight.Medium)
                        if (p.what.isNotEmpty()) {
                            Spacer(Modifier.height(3.dp))
                            Text(p.what, color = t.muted, fontSize = 12.sp, fontFamily = AppFont, lineHeight = 17.sp)
                        }
                    }
                }
            }
            if (brief.make.isNotEmpty()) {
                item { BriefTitle("make") }
                items(brief.make.size) { i ->
                    val s = brief.make[i]
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                        Text(
                            "${i + 1}",
                            color = t.accentStrong,
                            fontSize = 13.sp,
                            fontFamily = AppFont,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.width(22.dp),
                        )
                        Column {
                            Text(s.step, color = t.text, fontSize = 13.sp, fontFamily = AppFont)
                            if (s.detail.isNotEmpty()) {
                                Text(s.detail, color = t.muted, fontSize = 12.sp, fontFamily = AppFont, lineHeight = 17.sp)
                            }
                        }
                    }
                }
            }
            if (brief.steal.isNotEmpty()) {
                item { BriefTitle("steal") }
                items(brief.steal.size) { i ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
                        Text("·", color = t.accentStrong, fontSize = 13.sp, modifier = Modifier.width(12.dp))
                        Text(brief.steal[i], color = t.text, fontSize = 13.sp, fontFamily = AppFont, lineHeight = 18.sp)
                    }
                }
            }
            if (brief.buildPrompt.isNotEmpty()) {
                item { BriefTitle("build prompt") }
                item {
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .background(t.surface2)
                            .border(1.dp, t.line, RoundedCornerShape(0.dp))
                            .padding(12.dp),
                    ) {
                        Text(
                            brief.buildPrompt,
                            color = t.text,
                            fontSize = 12.sp,
                            fontFamily = AppFont,
                            lineHeight = 18.sp,
                        )
                        Spacer(Modifier.height(8.dp))
                        FlatButton(text = "copy", ghost = true, onClick = onCopyPrompt)
                    }
                }
            }
            if (brief.refs.isNotEmpty()) {
                item { BriefTitle("from your vault") }
                item {
                    // horizontal strip: no empty gutter on the right, and the
                    // wall scrolls instead of wrapping into a ragged grid.
                    LazyRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        contentPadding = PaddingValues(end = 16.dp),
                    ) {
                        items(brief.refs.size) { i ->
                            val r = brief.refs[i]
                            Box(
                                Modifier
                                    .width(96.dp)
                                    .height(120.dp)
                                    .background(t.surface)
                                    .border(1.dp, t.line, RoundedCornerShape(0.dp))
                                    .clickable { openDetail(r.id) },
                            ) {
                                if (r.thumb.isNotEmpty()) {
                                    AsyncImage(
                                        model = Api.mediaUrl(r.thumb),
                                        contentDescription = r.title,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.fillMaxSize(),
                                    )
                                } else {
                                    Text(
                                        r.title.take(60),
                                        color = t.muted,
                                        fontSize = 10.sp,
                                        fontFamily = AppFont,
                                        modifier = Modifier.padding(6.dp),
                                    )
                                }
                                Box(
                                    Modifier
                                        .align(Alignment.TopStart)
                                        .background(Color(0xB3120A0D))
                                        .padding(horizontal = 4.dp, vertical = 2.dp),
                                ) {
                                    Text(
                                        r.ref.ifEmpty { "r$i" },
                                        color = Color(0xFFFDF6F6),
                                        fontSize = 9.sp,
                                        fontFamily = AppFont,
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (brief.lensName.isNotEmpty()) {
                item {
                    Text(
                        "open brainstorm · lens: ${brief.lensName}",
                        color = t.muted,
                        fontSize = 11.sp,
                        fontFamily = AppFont,
                        modifier = Modifier.padding(top = 12.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun BriefHead(brief: Brief, about: String) {
    val t = LocalTaste.current
    Column(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 4.dp)) {
        // One tight chip row instead of five stacked lines: kind, quality, ask.
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (brief.kind.isNotEmpty()) {
                MetaChip(brief.kind, t.muted)
            }
            if (brief.slopScore >= 0) {
                val band = brief.slopBand.lowercase()
                val tint = when (band) {
                    "obvious", "template" -> t.danger
                    "mild" -> t.accentStrong
                    else -> t.muted
                }
                MetaChip(
                    "quality ${brief.slopScore} · ${brief.slopBand}" + (if (brief.slopRepaired) " · fixed" else ""),
                    tint,
                    filled = true,
                )
            }
            if (about.isNotBlank()) {
                MetaChip("asked · $about", t.muted, Modifier.weight(1f, fill = false))
            } else {
                MetaChip("vault pick", t.muted)
            }
        }
        Spacer(Modifier.height(8.dp))
        Text(
            brief.title.ifEmpty { "build brief" },
            color = t.text,
            fontSize = 21.sp,
            fontFamily = AppFont,
            fontWeight = FontWeight.Medium,
            lineHeight = 26.sp,
        )
        if (brief.oneLiner.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Text(
                brief.oneLiner,
                color = t.muted,
                fontSize = 13.sp,
                fontFamily = AppFont,
                lineHeight = 18.sp,
            )
        }
    }
}

@Composable
private fun MetaChip(
    text: String,
    color: Color,
    modifier: Modifier = Modifier,
    filled: Boolean = false,
) {
    // One shape for background AND border, otherwise the fill paints a square
    // box behind the rounded outline.
    val shape = RoundedCornerShape(999.dp)
    Row(
        modifier
            .background(if (filled) color.copy(alpha = 0.13f) else Color.Transparent, shape)
            .border(1.dp, color.copy(alpha = if (filled) 0.45f else 0.22f), shape)
            .padding(horizontal = 8.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text,
            color = color,
            fontSize = 10.sp,
            fontFamily = AppFont,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun InspireGallery(recent: List<RecentBrief>, onOpen: (String) -> Unit, modifier: Modifier = Modifier) {
    val t = LocalTaste.current
    if (recent.isEmpty()) {
        NoteBlock(
            "type an idea, or leave it empty and the vault picks one\n\nthe brief comes from what you already saved",
            modifier = modifier,
        )
        return
    }
    LazyColumn(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
    ) {
        item {
            Text(
                "ask above, or reopen one",
                color = t.muted,
                fontSize = 11.sp,
                fontFamily = AppFont,
                modifier = Modifier.padding(bottom = 8.dp),
            )
        }
        items(recent.size) { i ->
            val b = recent[i]
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable { onOpen(b.jobId) }
                    .padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    Modifier
                        .size(56.dp)
                        .background(t.surface2)
                        .border(1.dp, t.line, RoundedCornerShape(0.dp)),
                ) {
                    if (b.thumb.isNotEmpty()) {
                        AsyncImage(
                            model = Api.mediaUrl(b.thumb),
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        b.title.ifEmpty { "untitled brief" },
                        color = t.text,
                        fontSize = 14.sp,
                        fontFamily = AppFont,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        (b.about.ifEmpty { b.kind }).lowercase(),
                        color = t.muted,
                        fontSize = 11.sp,
                        fontFamily = AppFont,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.width(8.dp))
                if (b.score >= 0) {
                    Text(
                        "${b.score}",
                        color = when (b.band.lowercase()) {
                            "obvious", "template" -> t.danger
                            "mild" -> t.accentStrong
                            else -> t.muted
                        },
                        fontSize = 11.sp,
                        fontFamily = AppFont,
                    )
                }
            }
        }
    }
}

@Composable
private fun BriefTitle(text: String) {
    SectionLabel(text, Modifier.padding(top = 16.dp, bottom = 6.dp))
}

@Composable
private fun BriefCard(content: @Composable () -> Unit) {
    val t = LocalTaste.current
    Column(
        Modifier
            .fillMaxWidth()
            .padding(bottom = 6.dp)
            .background(t.surface2)
            .border(1.dp, t.lineSoft, RoundedCornerShape(0.dp))
            .padding(10.dp),
    ) {
        content()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PaletteRow(brief: Brief) {
    val t = LocalTaste.current
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        brief.palette.forEach { sw ->
            val c = hexColor(sw.hex)
            Column(Modifier.width(78.dp)) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(46.dp)
                        .background(c ?: t.surface2)
                        .border(1.dp, t.line, RoundedCornerShape(0.dp)),
                )
                Spacer(Modifier.height(3.dp))
                Text(
                    sw.hex.lowercase(),
                    color = t.text,
                    fontSize = 10.sp,
                    fontFamily = AppFont,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    sw.role.ifEmpty { sw.name },
                    color = t.muted,
                    fontSize = 9.sp,
                    fontFamily = AppFont,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private fun hexColor(hex: String): Color? = runCatching {
    Color(android.graphics.Color.parseColor(hex.trim()))
}.getOrNull()
