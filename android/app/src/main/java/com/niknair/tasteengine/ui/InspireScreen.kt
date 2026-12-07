package com.niknair.tasteengine.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.Icon
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.items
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
import androidx.core.content.FileProvider
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import coil.compose.AsyncImage
import com.niknair.tasteengine.LocalTaste
import com.niknair.tasteengine.AppFont
import com.niknair.tasteengine.net.Api
import com.niknair.tasteengine.net.Brief
import com.niknair.tasteengine.net.BriefLogo
import com.niknair.tasteengine.net.Spark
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
    var query by remember { mutableStateOf("") }
    var sort by remember { mutableStateOf("newest") }
    var kind by remember { mutableStateOf("") }
    var showSheet by remember { mutableStateOf(false) }
    // long-press a brief to pick it; the tray then deletes the batch
    var picked by remember { mutableStateOf<Set<String>>(emptySet()) }
    val brief = vm.brief
    val kinds = remember(vm.recentBriefs) {
        vm.recentBriefs.map { it.kind.lowercase() }.filter { it.isNotBlank() }.distinct().sorted()
    }
    val filteredRecent = remember(vm.recentBriefs, query, sort, kind) {
        val q = query.trim().lowercase()
        vm.recentBriefs
            .filter { kind.isBlank() || it.kind.equals(kind, ignoreCase = true) }
            .filter {
                q.isBlank() || it.title.lowercase().contains(q) ||
                    it.about.lowercase().contains(q) || it.kind.lowercase().contains(q)
            }
            .sortedWith(
                when (sort) {
                    "oldest" -> compareBy { it.updatedAt }
                    "best" -> compareByDescending { it.score }
                    "worst" -> compareBy { it.score }
                    else -> compareByDescending { it.updatedAt }
                }
            )
    }

    LaunchedEffect(brief) {
        if (brief == null) vm.loadRecentBriefs()
    }

    // a post or a selection handed over a seed set: fire the brief at once,
    // no modal between the tap and the job
    LaunchedEffect(vm.pendingSeeds) {
        if (vm.pendingSeeds.isNotEmpty()) {
            val seeds = vm.consumeSeeds()
            ask = ""
            query = ""
            vm.runBrief("", seeds)
        }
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
            vm = vm,
            brief = brief,
            sparks = vm.sparks,
            about = vm.briefAbout,
            loading = brief == null && vm.briefLoading,
            error = vm.briefError,
            recent = filteredRecent,
            onOpenRecent = vm::openBriefJob,
            picked = picked,
            onTogglePick = { id -> picked = if (id in picked) picked - id else picked + id },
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
            onExportBrief = {
                scope.launch {
                    val jobId = vm.briefJobId.orEmpty()
                    val html = vm.briefHtml()
                    if (html.isBlank()) {
                        Toast.makeText(context, "no export from the server", Toast.LENGTH_SHORT).show()
                    } else {
                        shareHtml(context, jobId, brief?.title ?: "build brief", html)
                    }
                }
            },
            modifier = Modifier.weight(1f),
        )

        // inspire bar: the posts bar's furniture, always visible — search field
        // (enter fires the brief) and hamburger for filter/sort. No
        // navigationBarsPadding: the tab bar below already consumes the inset,
        // and stacking it here leaves a crimson gap between the two bars.
        if (picked.isNotEmpty()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(BottomBarHeight)
                    .background(t.surface)
                    .padding(start = 14.dp, end = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "${picked.size} selected",
                    color = t.accentStrong,
                    fontSize = 12.sp,
                    fontFamily = AppFont,
                )
                Spacer(Modifier.weight(1f))
                SelectionIcon(desc = "delete ${picked.size} briefs", danger = true, onClick = {
                    val ids = picked.toList()
                    picked = emptySet()
                    vm.deleteRecentBriefs(ids) { n ->
                        Toast.makeText(context, "$n deleted", Toast.LENGTH_SHORT).show()
                    }
                }) {
                    Icon(Icons.Default.Delete, contentDescription = null, tint = t.danger, modifier = Modifier.size(20.dp))
                }
                Spacer(Modifier.width(6.dp))
                FlatButton("x", ghost = true, onClick = { picked = emptySet() })
            }
        } else Row(
            Modifier
                .fillMaxWidth()
                .height(BottomBarHeight)
                .background(t.surface)
                .padding(start = 10.dp, end = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SearchRow(
                value = ask,
                // one field: it searches the list and becomes the ask
                onValueChange = { ask = it; query = it },
                // the web's brief input placeholder
                placeholder = "ask for an idea…",
                focused = false,
                onFocusChange = { },
                onSubmit = {
                    focus.clearFocus()
                    vm.runBrief(ask.trim())
                },
                onClear = { ask = ""; query = "" },
                modifier = Modifier
                    .weight(1f)
                    .height(38.dp),
            )
            Spacer(Modifier.width(6.dp))
            ToolIcon(active = showSheet, onClick = { showSheet = true }, desc = "filter, sort, grid") {
                HamburgerGlyph(if (showSheet) t.accentStrong else t.text)
            }
        }
    }

    if (showSheet) {
        GridMenuSheet(vm = vm, onDismiss = { showSheet = false }) {
            SectionLabel("sort")
            Spacer(Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // chips apply and the sheet stays open, like the posts sheet —
                // rapid-fire sorting/filtering without reopening
                listOf("newest" to "newest", "oldest" to "oldest", "best" to "best quality", "worst" to "worst quality").forEach { (value, label) ->
                    Chip(label, active = sort == value, count = null) {
                        sort = value
                    }
                }
            }
            Spacer(Modifier.height(16.dp))
            SectionLabel("mode")
            Spacer(Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Chip("1 build", active = vm.inspireMode == "brief", count = null) {
                    vm.inspireMode = "brief"
                }
                Chip("sparks", active = vm.inspireMode == "sparks", count = null) {
                    vm.inspireMode = "sparks"
                }
            }
            if (kinds.isNotEmpty()) {
                Spacer(Modifier.height(16.dp))
                SectionLabel("kind")
                Spacer(Modifier.height(6.dp))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Chip("all", active = kind.isBlank(), count = null) {
                        kind = ""
                    }
                    kinds.forEach { k ->
                        Chip(k, active = kind == k, count = null) {
                            kind = k
                        }
                    }
                }
            }
        }
    }
}

private fun promptOnly(brief: Brief?): String = brief?.buildPrompt ?: ""

/** Write the server's HTML export to cache and hand it to the system share sheet. */
private fun shareHtml(context: Context, jobId: String, title: String, html: String) {
    try {
        val dir = File(context.cacheDir, "shared").apply { mkdirs() }
        val name = "brief-" + jobId.ifEmpty { System.currentTimeMillis().toString() } + ".html"
        val file = File(dir, name)
        file.writeText(html)
        val uri = FileProvider.getUriForFile(context, "com.niknair.tasteengine.files", file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/html"
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, title)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(send, "export brief"))
    } catch (e: Exception) {
        Toast.makeText(context, e.message ?: "could not export", Toast.LENGTH_SHORT).show()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BriefBody(
    vm: VaultVm,
    brief: Brief?,
    sparks: List<Spark>,
    about: String,
    loading: Boolean,
    error: String?,
    recent: List<RecentBrief>,
    onOpenRecent: (String) -> Unit,
    openDetail: (String) -> Unit,
    onCopyPrompt: () -> Unit,
    onExportBrief: () -> Unit,
    picked: Set<String> = emptySet(),
    onTogglePick: (String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val t = LocalTaste.current
    when {
        brief == null && !loading && error != null -> NoteBlock(
            error + "\n\ntap back to return to the list",
            modifier = modifier.fillMaxSize(),
        )
        brief == null && !loading && sparks.isNotEmpty() -> SparkList(
            sparks = sparks,
            about = about,
            openDetail = openDetail,
            modifier = modifier.fillMaxSize(),
        )
        brief == null && !loading -> InspireGallery(
            vm = vm,
            recent = recent,
            onOpen = onOpenRecent,
            picked = picked,
            onToggle = onTogglePick,
            modifier = modifier.fillMaxSize(),
        )
        brief == null -> Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            PulseText(
                if (about.isBlank()) "picking from your vault…" else "pulling references for “$about”…",
                t.accentStrong,
            )
        }
        else -> LazyColumn(
            modifier = modifier.fillMaxWidth(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 28.dp),
        ) {
            item { BriefHead(brief, about) }
            brief.logo?.let { item { BriefLogoCard(it) } }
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
            item { BriefTitle("font") }
            item { BriefFontPicks(brief) }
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
            item { BriefRenders(brief) }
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
            // the brief leaves the app as a file, not only as clipboard text
            item {
                FlowRow(
                    Modifier
                        .fillMaxWidth()
                        .padding(top = 18.dp, bottom = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FlatButton(text = "copy markdown", ghost = true, onClick = onCopyPrompt)
                    FlatButton(text = "export html", onClick = onExportBrief)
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
    val t = LocalTaste.current
    val shape = RoundedCornerShape(0.dp)
    Row(
        modifier
            .background(if (filled) color.copy(alpha = 0.34f) else Color.Transparent, shape)
            .border(1.dp, color.copy(alpha = if (filled) 0.85f else 0.3f), shape)
            .padding(horizontal = 8.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text,
            color = if (filled) t.text else color,
            fontSize = 10.sp,
            fontFamily = AppFont,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun InspireGallery(
    vm: VaultVm,
    recent: List<RecentBrief>,
    onOpen: (String) -> Unit,
    picked: Set<String> = emptySet(),
    onToggle: (String) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val t = LocalTaste.current
    // the caller's modifier carries the weight(1f) that reserves the space
    // ABOVE the inspire bar — dropping it here pushes the bar off-screen.
    if (recent.isEmpty()) {
            NoteBlock(
                "type an idea in the bar below, or leave it empty and the vault picks one\n\nevery brief you ask for lands here",
                modifier = modifier.fillMaxSize(),
            )
        } else if (recent.isEmpty()) {
            NoteBlock("nothing matches that.\n\ntry a different word, or clear the filter", modifier = modifier.fillMaxSize())
        } else {
            LazyVerticalStaggeredGrid(
                columns = StaggeredGridCells.Fixed(vm.gridColumns.coerceIn(1, 4)),
                modifier = modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 10.dp, end = 10.dp, bottom = 20.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalItemSpacing = 6.dp,
            ) {
                items(recent.size) { i ->
                    val b = recent[i]
                    val isPicked = picked.contains(b.jobId)
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .background(if (isPicked) t.accentStrong.copy(alpha = 0.18f) else t.surface)
                            .border(
                                if (isPicked) 1.5.dp else 1.dp,
                                if (isPicked) t.accentStrong else t.line,
                                RoundedCornerShape(0.dp),
                            )
                            .combinedClickable(
                                onClick = { if (picked.isEmpty()) onOpen(b.jobId) else onToggle(b.jobId) },
                                onLongClick = { onToggle(b.jobId) },
                            )
                            .padding(8.dp),
                    ) {
                        // the card image always shows when the job has one —
                        // the server sends the first reference's cover and its
                        // real aspect (same payload the web gallery renders)
                        if (b.thumb.isNotEmpty()) {
                            Box(
                                Modifier
                                    .fillMaxWidth()
                                    .aspectRatio(if (b.aspect > 0f) b.aspect else 1f)
                                    .background(t.surface2)
                                    .border(1.dp, t.line, RoundedCornerShape(0.dp)),
                            ) {
                                AsyncImage(
                                    model = Api.mediaUrl(b.thumb),
                                    contentDescription = null,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize(),
                                )
                            }
                            Spacer(Modifier.height(6.dp))
                        }
                        Text(
                            b.title.ifEmpty { b.about.ifEmpty { "untitled brief" } },
                            color = t.text,
                            fontSize = 13.sp,
                            fontFamily = AppFont,
                            fontWeight = FontWeight.Medium,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (b.score >= 0) {
                            Spacer(Modifier.height(6.dp))
                            Text(
                                "${b.score} · ${b.band.lowercase()}",
                                color = when (b.band.lowercase()) {
                                    "obvious", "template" -> t.danger
                                    "mild" -> t.accentStrong
                                    else -> t.muted
                                },
                                fontSize = 10.sp,
                                fontFamily = AppFont,
                            )
                        }
                    }
                }
            }
        }
    }


/** Sparks: a scan sheet. Name, one line, why it fits, and how many saved posts
 *  it came from. Tap a row to open its first reference. */
@Composable
private fun SparkList(
    sparks: List<Spark>,
    about: String,
    openDetail: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = LocalTaste.current
    LazyColumn(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 28.dp),
    ) {
        item {
            Text(
                about.ifBlank { "sparks" },
                color = t.text,
                fontSize = 20.sp,
                fontFamily = AppFont,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            Text(
                "${sparks.size} ideas",
                color = t.muted,
                fontSize = 11.sp,
                fontFamily = AppFont,
                modifier = Modifier.padding(bottom = 10.dp),
            )
        }
        items(sparks.size) { i ->
            val spark = sparks[i]
            val firstRef = spark.refIds.firstOrNull()
            Column(
                Modifier
                    .fillMaxWidth()
                    .clickable(enabled = firstRef != null) { firstRef?.let(openDetail) }
                    .background(t.surface2)
                    .border(1.dp, t.lineSoft, RoundedCornerShape(0.dp))
                    .padding(10.dp),
            ) {
                    Text(
                        "${i + 1}. ${spark.title}",
                        color = t.accentStrong,
                        fontSize = 14.sp,
                        fontFamily = AppFont,
                    )
                    if (spark.oneLiner.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text(spark.oneLiner, color = t.text, fontSize = 13.sp, fontFamily = AppFont)
                    }
                    if (spark.whyNow.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text(spark.whyNow, color = t.muted, fontSize = 11.sp, fontFamily = AppFont)
                    }
                    if (spark.refIds.isNotEmpty()) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            "${spark.refIds.size} saved post${if (spark.refIds.size == 1) "" else "s"}",
                            color = t.muted,
                            fontSize = 11.sp,
                            fontFamily = AppFont,
                        )
                    }
            }
            Spacer(Modifier.height(8.dp))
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

// ---------------------------------------------------------------- logo / font / renders
// Parity with the web brief: a Logo Modernism mark, five real faces from the local
// font engine, and a renders section that is collapsed until you press it.

@Composable
private fun BriefLogoCard(logo: BriefLogo) {
    val t = LocalTaste.current
    BriefCard {
        Text(
            "logo",
            color = t.muted,
            fontSize = 11.sp,
            fontFamily = AppFont,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.padding(bottom = 6.dp),
        )
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
            Box(
                Modifier
                    .size(96.dp)
                    .background(t.surface2)
                    .border(1.dp, t.line, RoundedCornerShape(0.dp)),
            ) {
                AsyncImage(
                    model = Api.base() + "/logos/" + logo.id + ".jpg",
                    contentDescription = "suggested logo mark",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize().padding(6.dp),
                )
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                if (logo.why.isNotEmpty()) {
                    Text(logo.why, color = t.text, fontSize = 12.sp, fontFamily = AppFont, lineHeight = 17.sp)
                }
                if (logo.caption.isNotEmpty()) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "Logo Modernism ${logo.id} · ${logo.caption}",
                        color = t.muted,
                        fontSize = 11.sp,
                        fontFamily = AppFont,
                        lineHeight = 15.sp,
                    )
                }
            }
        }
    }
}

private data class FontPick(val id: String, val name: String, val category: String, val license: String, val face: FontFamily?)

@Composable
private fun BriefFontPicks(brief: Brief) {
    val t = LocalTaste.current
    val ctx = LocalContext.current
    var picks by remember(brief.title) { mutableStateOf<List<FontPick>>(emptyList()) }
    var failed by remember(brief.title) { mutableStateOf(false) }

    LaunchedEffect(brief.title) {
        val q = (brief.themes.joinToString(" ") { it.name } + " " + brief.oneLiner + " " + brief.kind)
            .trim().take(200)
        if (q.isBlank()) return@LaunchedEffect
        val out = mutableListOf<FontPick>()
        try {
            val arr = Api.fontPicks(q).optJSONArray("fonts") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val id = o.optString("id")
                val name = o.optString("name")
                if (name.isEmpty()) continue
                // A real TTF is what makes this a preview instead of a name list.
                val face = if (id.isNotEmpty()) runCatching {
                    val f = File(ctx.cacheDir, "bf-$id.ttf")
                    if (!f.exists() || f.length() < 1024L) f.writeBytes(Api.bytes("/fontfile/$id"))
                    FontFamily(Font(f))
                }.getOrNull() else null
                out.add(FontPick(id, name, o.optString("category"), o.optString("license"), face))
            }
        } catch (_: Exception) {
            failed = true
        }
        picks = out
    }

    when {
        picks.isEmpty() && !failed -> PulseText("pulling fonts…", t.accentStrong)
        picks.isEmpty() -> NoteBlock("no fonts came back from the font engine")
        else -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            picks.forEach { p ->
                BriefCard {
                    Text(
                        p.name,
                        color = t.accentStrong,
                        fontSize = 15.sp,
                        fontFamily = p.face ?: AppFont,
                        fontWeight = FontWeight.Medium,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (p.category.isNotEmpty()) Mark(p.category.lowercase(), color = t.muted)
                        if (p.license.isNotEmpty()) {
                            Spacer(Modifier.width(6.dp))
                            Mark(p.license.lowercase(), color = t.muted)
                        }
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "the quick brown fox jumps over the lazy dog",
                        color = t.text,
                        fontSize = 13.sp,
                        fontFamily = p.face ?: AppFont,
                        lineHeight = 18.sp,
                    )
                }
            }
        }
    }
}

@Composable
private fun BriefRenders(brief: Brief) {
    val t = LocalTaste.current
    val scope = rememberCoroutineScope()
    var open by remember(brief.title) { mutableStateOf(false) }
    var busy by remember(brief.title) { mutableStateOf(false) }
    var images by remember(brief.title) { mutableStateOf<List<String>>(emptyList()) }
    var error by remember(brief.title) { mutableStateOf("") }

    Column(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 6.dp)) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable { open = !open }
                .padding(vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("renders", color = t.muted, fontSize = 11.sp, fontFamily = AppFont, fontWeight = FontWeight.Medium)
            Spacer(Modifier.weight(1f))
            Text(if (open) "▾" else "▸", color = t.muted, fontSize = 12.sp, fontFamily = AppFont)
        }
        if (open) {
            FlatButton(
                text = if (busy) "rendering…" else "render 2 samples",
                onClick = render@{
                    if (busy) return@render
                    busy = true
                    error = ""
                    images = emptyList()
                    scope.launch {
                        try {
                            val direction = JSONObject()
                                .put("title", brief.title)
                                .put("summary", listOf(brief.oneLiner, brief.shape).filter { it.isNotEmpty() }.joinToString(" — "))
                                .put("tags", JSONArray(brief.themes.map { it.name }))
                            val pal = JSONArray()
                            brief.palette.forEach { pal.put(JSONObject().put("hex", it.hex).put("role", it.role)) }
                            direction.put("palette", pal)
                            val facets = JSONArray()
                            brief.parts.forEach { facets.put(JSONObject().put("name", it.name).put("what", it.what)) }
                            direction.put(
                                "materials",
                                JSONObject()
                                    .put("name", brief.themes.firstOrNull()?.name ?: brief.kind)
                                    .put("concept", brief.shape)
                                    .put("facets", facets),
                            )
                            val subject = listOf(brief.title, brief.oneLiner)
                                .filter { it.isNotEmpty() }.joinToString(" — ").ifEmpty { "this build" }
                            val started = Api.previewStart("", direction, subject).optString("job_id")
                            if (started.isEmpty()) throw IllegalStateException("no render job")
                            while (true) {
                                delay(1600)
                                val job = Api.previewStatus(started)
                                when (job.optString("state")) {
                                    "done" -> {
                                        val res = job.optJSONObject("result")
                                        val arr = res?.optJSONArray("images") ?: JSONArray()
                                        images = (0 until arr.length()).map { arr.optString(it) }
                                        open = true
                                        break
                                    }
                                    "error" -> {
                                        error = "render failed: " + job.optString("error", "unknown")
                                        break
                                    }
                                    "missing" -> {
                                        error = "render job vanished"
                                        break
                                    }
                                }
                            }
                        } catch (e: Exception) {
                            error = "render failed: " + (e.message ?: "unknown")
                        } finally {
                            busy = false
                        }
                    }
                },
            )
            if (error.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                Text(error, color = t.danger, fontSize = 12.sp, fontFamily = AppFont)
            }
            if (images.isNotEmpty()) {
                Spacer(Modifier.height(10.dp))
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    images.forEach { name ->
                        AsyncImage(
                            model = Api.mediaUrl(name),
                            contentDescription = "sample render",
                            contentScale = ContentScale.Fit,
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(t.surface2)
                                .border(1.dp, t.line, RoundedCornerShape(0.dp)),
                        )
                    }
                }
            }
        }
    }
}
