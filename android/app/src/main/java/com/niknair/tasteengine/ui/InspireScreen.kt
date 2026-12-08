package com.niknair.tasteengine.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import com.niknair.tasteengine.Session
import com.niknair.tasteengine.net.Api
import com.niknair.tasteengine.net.BriefRef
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
    // gallery filter, separate from vm.inspireMode (which picks the NEXT run)
    var modeFilter by remember { mutableStateOf("") }
    var showSheet by remember { mutableStateOf(false) }
    // long-press a brief to pick it; the tray then deletes the batch
    var picked by remember { mutableStateOf<Set<String>>(emptySet()) }
    val brief = vm.brief
    val kinds = remember(vm.recentBriefs) {
        vm.recentBriefs.map { it.kind.lowercase() }.filter { it.isNotBlank() }.distinct().sorted()
    }
    val filteredRecent = remember(vm.recentBriefs, query, sort, kind, modeFilter) {
        val q = query.trim().lowercase()
        vm.recentBriefs
            .filter { modeFilter.isBlank() || it.mode.equals(modeFilter, ignoreCase = true) }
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

    // A post or a selection handed over a seed set: fire the brief at once, no
    // modal between the tap and the job. Mode is forced to one BUILD — the bolt
    // means "build around this", and an inspireMode left on "sparks" by an
    // earlier run used to turn a selection of posts into six one-liners.
    LaunchedEffect(vm.pendingSeeds) {
        if (vm.pendingSeeds.isNotEmpty()) {
            val seeds = vm.consumeSeeds()
            // the steer sheet picked the mode and the ask; default to one build
            val mode = vm.consumeSeedMode()
            val about = vm.consumeSeedAbout()
            ask = about
            query = ""
            vm.inspireMode = mode
            vm.runBrief(about, seeds, mode = mode)
        }
    }

    // one share action, used by the brief body and by the bottom action bar
    val shareBrief: () -> Unit = {
        scope.launch {
            val jobId = vm.briefJobId.orEmpty()
            val html = vm.briefHtml()
            if (html.isBlank()) {
                Toast.makeText(context, "no export from the server", Toast.LENGTH_SHORT).show()
            } else {
                shareHtml(context, jobId, brief?.title ?: "build brief", html)
            }
        }
    }
    var showDelete by remember { mutableStateOf(false) }
    val resultOpen = brief != null || vm.sparks.isNotEmpty()
    Column(
        Modifier
            .fillMaxSize()
            // A brief or a sparks run is a page of its own: the same canvas a
            // post's detail paints on, not the crimson grid field.
            .background(if (resultOpen || vm.briefLoading) t.canvas else t.field)
            .statusBarsPadding(),
    ) {
        // A brief or a sparks run is a page of its own, like a post's detail:
        // a back control at the top and the actions at the bottom, instead of
        // leaving the reader to guess that system back is the way out.
        if (resultOpen || vm.briefLoading) {
            // the post detail's own bar: a plain 48dp IconButton on the canvas
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = { vm.clearBrief() }) {
                    Icon(
                        Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = "back",
                        tint = t.text,
                    )
                }
            }
        }
        // no tab label up top: the other tabs do not carry one either, and the
        // prompt bar belongs at the bottom with every other control
        BriefBody(
            vm = vm,
            brief = brief,
            sparks = vm.sparks,
            sparkRefs = vm.sparkRefs,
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
            onExportBrief = { shareBrief() },
            modifier = Modifier.weight(1f),
        )

        // inspire bar: the posts bar's furniture, always visible — search field
        // (enter fires the brief) and hamburger for filter/sort. No
        // navigationBarsPadding: the tab bar below already consumes the inset,
        // and stacking it here leaves a crimson gap between the two bars.
        // A brief or a sparks run owns the whole screen: no search field, no
        // hamburger. Those belong to the grid.
        if (resultOpen || vm.briefLoading) {

            // exactly the post detail's bar: canvas ground, no fixed Row height,
            // cells BottomBarHeight tall
            Row(
                Modifier
                    .fillMaxWidth()
                    .background(t.canvas)
                    .navigationBarsPadding()
                    .padding(horizontal = 4.dp),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ResultAction(onClick = { shareBrief() }) {
                    Icon(
                        Icons.Default.Share,
                        contentDescription = "share",
                        tint = t.text,
                        modifier = Modifier.size(23.dp),
                    )
                }
                ResultAction(onClick = { showDelete = true }) {
                    Icon(
                        Icons.Default.Delete,
                        contentDescription = "delete",
                        tint = t.danger,
                        modifier = Modifier.size(23.dp),
                    )
                }
            }
            if (showDelete) {
                AlertDialog(
                    onDismissRequest = { showDelete = false },
                    title = { Text("delete this brief?", color = t.text, fontFamily = AppFont) },
                    text = {
                        Text(
                            "The brief and any renders that came with it go with it.",
                            color = t.muted,
                            fontSize = 13.sp,
                            fontFamily = AppFont,
                        )
                    },
                    confirmButton = {
                        FlatButton(text = "delete", onClick = {
                            showDelete = false
                            val id = vm.briefJobId
                            if (id != null) {
                                vm.deleteRecentBriefs(listOf(id)) { vm.clearBrief() }
                            }
                        })
                    },
                    dismissButton = {
                        FlatButton(text = "cancel", ghost = true, onClick = { showDelete = false })
                    },
                    containerColor = t.surface,
                )
            }
        } else if (picked.isNotEmpty()) {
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
                // same 38dp square as the other tabs' bars, not a text "x"
                SelectionIcon(desc = "exit selection", onClick = { picked = emptySet() }) {
                    Icon(Icons.Default.Close, contentDescription = null, tint = t.text, modifier = Modifier.size(20.dp))
                }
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
            SectionLabel("show")
            Spacer(Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // what the gallery lists — a corner mark on each card says the
                // same thing, this narrows the wall down to one of them
                Chip("all", active = modeFilter.isBlank(), count = null) {
                    modeFilter = ""
                }
                Chip("briefs", active = modeFilter == "brief", count = null) {
                    modeFilter = "brief"
                }
                Chip("sparks", active = modeFilter == "sparks", count = null) {
                    modeFilter = "sparks"
                }
            }
            Spacer(Modifier.height(16.dp))
            if (kinds.isNotEmpty()) {
                SectionLabel("kind")
                Spacer(Modifier.height(6.dp))
                // one sideways line, like the follow-ups sheet: chips never wrap
                Row(
                    Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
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
@Composable
private fun RowScope.ResultAction(
    onClick: () -> Unit,
    content: @Composable () -> Unit,
) {
    Column(
        Modifier
            .width(56.dp)
            .height(BottomBarHeight)
            .clickable { onClick() },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        content()
    }
}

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
    sparkRefs: List<BriefRef>,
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
            error,
            modifier = modifier.fillMaxSize(),
        )
        brief == null && !loading && sparks.isNotEmpty() -> SparkList(
            sparks = sparks,
            refs = sparkRefs,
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
        else -> Column(
            modifier = modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(start = 16.dp, end = 16.dp, bottom = 28.dp),
        ) {
            BriefHead(brief, about)
            brief.logo?.let { logo -> Section("logo", "logo") { BriefLogoCard(logo) } }
            if (brief.themes.isNotEmpty()) {
                Section("themes", "themes", brief.themes.size.toString()) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        brief.themes.forEach { th ->
                            BriefCard {
                                Text(th.name, color = t.accentStrong, fontSize = 14.sp, fontFamily = AppFont, fontWeight = FontWeight.Medium)
                                if (th.why.isNotEmpty()) {
                                    Spacer(Modifier.height(3.dp))
                                    Text(th.why, color = t.muted, fontSize = 12.sp, fontFamily = AppFont, lineHeight = 17.sp)
                                }
                            }
                        }
                    }
                }
            }
            if (brief.palette.isNotEmpty()) {
                Section("palette", "palette", brief.palette.size.toString()) { PaletteRow(brief) }
            }
            Section("font", "font") { BriefFontPicks(brief) }
            Section("renders", "renders") { BriefRenders(vm) }
            if (brief.make.isNotEmpty()) {
                Section("make", "make", brief.make.size.toString()) {
                    brief.make.forEachIndexed { i, st ->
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
                                Text(st.step, color = t.text, fontSize = 13.sp, fontFamily = AppFont)
                                if (st.detail.isNotEmpty()) {
                                    Text(st.detail, color = t.muted, fontSize = 12.sp, fontFamily = AppFont, lineHeight = 17.sp)
                                }
                            }
                        }
                    }
                }
            }
            if (brief.steal.isNotEmpty()) {
                Section("steal", "steal") {
                    brief.steal.forEachIndexed { i, line ->
                        if (line.isBlank()) return@forEachIndexed
                        Row(Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
                            Text("·", color = t.accentStrong, fontSize = 13.sp, modifier = Modifier.width(12.dp))
                            Text(line, color = t.text, fontSize = 13.sp, fontFamily = AppFont, lineHeight = 18.sp)
                        }
                        // the saved post this line steals from: a small square, like the web
                        val token = brief.stealRefs.getOrNull(i).orEmpty()
                        if (token.isNotEmpty()) {
                            val hit = brief.refs.firstOrNull {
                                it.ref.equals(token, ignoreCase = true) || it.id == token
                            }
                            if (hit != null) {
                                Box(
                                    Modifier
                                        .padding(start = 12.dp, top = 4.dp, bottom = 8.dp)
                                        .size(52.dp)
                                        .background(t.surface)
                                        .clickable { openDetail(hit.id) },
                                ) {
                                    if (hit.thumb.isNotEmpty()) {
                                        AsyncImage(
                                            model = Api.mediaUrl(hit.thumb),
                                            contentDescription = hit.title,
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier.fillMaxSize(),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (brief.buildPrompt.isNotEmpty()) {
                Section("build prompt", "build prompt") {
                    // Was surface2 (near black) behind body text: on the charcoal
                    // field it read as a hole. A hairline box on the field is
                    // enough to say "this is the block you copy".
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .background(t.surface.copy(alpha = 0.55f))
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
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            SelectionIcon(desc = "copy the build prompt", onClick = onCopyPrompt) {
                                CopyGlyph(t.text, Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
            if (brief.refs.isNotEmpty()) {
                Section("refs", "from your vault", brief.refs.size.toString()) {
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
                            }
                        }
                    }
                }
            }
            if (brief.lensName.isNotEmpty()) {
                Text(
                    "open brainstorm · lens: ${brief.lensName}",
                    color = t.muted,
                    fontSize = 11.sp,
                    fontFamily = AppFont,
                    modifier = Modifier.padding(top = 12.dp),
                )
            }
            // One action, icon only: the share sheet carries the file (and the
            // copy target with it). Two text buttons for one intent read as
            // clutter at the end of every brief.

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
            // Order the owner asked for: what was asked, then the kind, then the
            // quality band.
            if (about.isNotBlank()) {
                MetaChip("asked · $about", t.muted, Modifier.weight(1f, fill = false))
            }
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
            if (about.isBlank()) {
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

/** Two offset squares: "copy", without pulling in icons-extended. */
/** A frame with a spark: "make pictures from this". */
@Composable
private fun RenderGlyph(tint: Color, modifier: Modifier = Modifier) {
    // a photo: frame, sun, ridge. Nothing here that could be read as a bolt.
    Canvas(modifier) {
        val w = size.width
        val h = size.height
        val strokePx = size.minDimension * 0.09f
        drawRoundRect(
            color = tint,
            topLeft = androidx.compose.ui.geometry.Offset(strokePx / 2f, strokePx / 2f),
            size = androidx.compose.ui.geometry.Size(w - strokePx, h - strokePx),
            cornerRadius = androidx.compose.ui.geometry.CornerRadius(size.minDimension * 0.10f),
            style = androidx.compose.ui.graphics.drawscope.Stroke(width = strokePx),
        )
        drawCircle(
            color = tint,
            radius = size.minDimension * 0.075f,
            center = androidx.compose.ui.geometry.Offset(w * 0.32f, h * 0.32f),
        )
        val p = androidx.compose.ui.graphics.Path().apply {
            moveTo(w * 0.14f, h * 0.80f)
            lineTo(w * 0.42f, h * 0.50f)
            lineTo(w * 0.58f, h * 0.68f)
            lineTo(w * 0.70f, h * 0.56f)
            lineTo(w * 0.88f, h * 0.80f)
            close()
        }
        drawPath(p, tint)
    }
}

@Composable
private fun CopyGlyph(tint: Color, modifier: Modifier = Modifier) {
    Canvas(modifier) {
        val w = size.width
        val h = size.height
        val stroke = androidx.compose.ui.graphics.drawscope.Stroke(width = size.minDimension * 0.09f)
        drawRoundRect(
            color = tint,
            topLeft = androidx.compose.ui.geometry.Offset(w * 0.30f, h * 0.10f),
            size = androidx.compose.ui.geometry.Size(w * 0.60f, h * 0.60f),
            cornerRadius = androidx.compose.ui.geometry.CornerRadius(w * 0.06f),
            style = stroke,
        )
        drawRoundRect(
            color = tint,
            topLeft = androidx.compose.ui.geometry.Offset(w * 0.10f, h * 0.30f),
            size = androidx.compose.ui.geometry.Size(w * 0.60f, h * 0.60f),
            cornerRadius = androidx.compose.ui.geometry.CornerRadius(w * 0.06f),
            style = stroke,
        )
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
                    // the card's chrome lives on the Box so the corner mark can
                    // sit on the card's own ground, outside the picture
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .background(if (isPicked) t.accentStrong.copy(alpha = 0.18f) else t.surface)
                            // no outline: the picture and the corner bracket are
                            // enough; selection keeps its accent rim
                            .then(
                                if (isPicked) {
                                    Modifier.border(1.5.dp, t.accentStrong, RoundedCornerShape(0.dp))
                                } else {
                                    Modifier
                                },
                            )
                            .combinedClickable(
                                onClick = { if (picked.isEmpty()) onOpen(b.jobId) else onToggle(b.jobId) },
                                onLongClick = { onToggle(b.jobId) },
                            ),
                    ) {
                    Column(Modifier.fillMaxWidth().padding(8.dp)) {
                        // the card image always shows when the job has one —
                        // the server sends the first reference's cover and its
                        // real aspect (same payload the web gallery renders)
                        // A generated render beats the closest-reference cover:
                        // it is what the brief actually asked the model to make.
                        val cover = b.render.ifEmpty { b.thumb }
                        if (cover.isNotEmpty()) {
                            Box(
                                Modifier
                                    .fillMaxWidth()
                                    .aspectRatio(if (b.aspect > 0f) b.aspect else 1f)
                                    .background(t.surface2),
                            ) {
                                AsyncImage(
                                    model = Api.mediaUrl(cover),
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
                        // No slop score / band on the card: the grid is a
                        // picture and a name. The number still lives in the brief.
                    }
                    // L bracket on the card's own dark ground, outside the
                    // picture: brief = accent rose, sparks = amber
                    Canvas(
                        Modifier
                            .align(Alignment.TopStart)
                            .size(40.dp),
                    ) {
                        val c = if (b.mode == "sparks") Color(0xFFF0B429) else t.accentStrong
                        val thick = 8.dp.toPx()
                        drawRect(
                            c,
                            topLeft = androidx.compose.ui.geometry.Offset(0f, 0f),
                            size = androidx.compose.ui.geometry.Size(size.width, thick),
                        )
                        drawRect(
                            c,
                            topLeft = androidx.compose.ui.geometry.Offset(0f, 0f),
                            size = androidx.compose.ui.geometry.Size(thick, size.height),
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
    refs: List<BriefRef>,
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
                        val mine = refs.filter { it.id in spark.refIds }
                        if (mine.isEmpty()) {
                            Text(
                                "${spark.refIds.size} saved post${if (spark.refIds.size == 1) "" else "s"}",
                                color = t.muted,
                                fontSize = 11.sp,
                                fontFamily = AppFont,
                            )
                        } else {
                            // the same sideways strip a brief's "from your vault"
                            // uses, so a spark shows the posts it came from
                            LazyRow(
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                contentPadding = PaddingValues(end = 10.dp),
                            ) {
                                items(mine.size) { k ->
                                    val r = mine[k]
                                    Box(
                                        Modifier
                                            .width(84.dp)
                                            .height(104.dp)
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
                                                r.title.take(50),
                                                color = t.muted,
                                                fontSize = 10.sp,
                                                fontFamily = AppFont,
                                                modifier = Modifier.padding(6.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
            }
            Spacer(Modifier.height(8.dp))
        }
    }
}

/** One brief section: a header that folds, remembered per section the same way
 *  the post detail remembers explainer / follow-ups, so a reopen keeps the state
 *  you left it in. Bodies are outside the clickable header, so a button inside a
 *  section can never toggle that section. */
@Composable
private fun Section(
    key: String,
    title: String,
    note: String = "",
    content: @Composable ColumnScope.() -> Unit,
) {
    val t = LocalTaste.current
    var open by remember { mutableStateOf(!Session.collapsed("brief-" + key)) }
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable {
                    open = !open
                    Session.setCollapsed("brief-" + key, !open)
                }
                .padding(top = 14.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                title,
                color = t.muted,
                fontSize = 11.sp,
                fontFamily = AppFont,
                fontWeight = FontWeight.Medium,
            )
            if (note.isNotEmpty()) {
                Spacer(Modifier.width(6.dp))
                Text(note, color = t.muted.copy(alpha = 0.6f), fontSize = 10.sp, fontFamily = AppFont)
            }
            Spacer(Modifier.weight(1f))
            Text(if (open) "▾" else "▸", color = t.muted, fontSize = 12.sp, fontFamily = AppFont)
        }
        if (open) content()
    }
}


@Composable
private fun BriefCard(
    modifier: Modifier = Modifier,
    content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit,
) {
    val t = LocalTaste.current
    Column(
        modifier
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
    // One row that scrolls sideways. The hex lives INSIDE its swatch (on the
    // colour, in contrasting ink) so the card stays narrow and six colours do
    // not wrap into two ragged rows.
    LazyRow(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        contentPadding = PaddingValues(end = 12.dp),
    ) {
        items(brief.palette.size) { i ->
            val sw = brief.palette[i]
            val c = hexColor(sw.hex) ?: t.surface2
            val lum = 0.2126f * c.red + 0.7152f * c.green + 0.0722f * c.blue
            val ink = if (lum > 0.55f) Color(0xFF120E0F) else Color(0xFFFDF6F6)
            Column(Modifier.width(64.dp)) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(58.dp)
                        .background(c)
                        .border(1.dp, t.line, RoundedCornerShape(0.dp))
                        .padding(5.dp),
                    contentAlignment = Alignment.BottomStart,
                ) {
                    Text(
                        sw.hex.lowercase(),
                        color = ink,
                        fontSize = 9.sp,
                        fontFamily = AppFont,
                        maxLines = 1,
                    )
                }
                Spacer(Modifier.height(3.dp))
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
        else -> LazyRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            contentPadding = PaddingValues(end = 12.dp),
        ) {
            items(picks.size) { i ->
                val p = picks[i]
                BriefCard(modifier = Modifier.width(210.dp).height(118.dp)) {
                    // every card is the same box: name on one line at a fixed
                    // size, meta on one line, specimen clamped to two lines —
                    // a face with tall metrics cannot stretch its card
                    Text(
                        p.name,
                        color = t.accentStrong,
                        fontSize = 14.sp,
                        fontFamily = p.face ?: AppFont,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(2.dp))
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (p.category.isNotEmpty()) Mark(p.category.lowercase(), color = t.muted)
                        if (p.license.isNotEmpty()) {
                            Spacer(Modifier.width(6.dp))
                            Mark(p.license.lowercase(), color = t.muted)
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    Text(
                        "the quick brown fox jumps over the lazy dog",
                        color = t.text,
                        fontSize = 12.sp,
                        fontFamily = p.face ?: AppFont,
                        lineHeight = 16.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun BriefRenders(vm: VaultVm) {
    val t = LocalTaste.current
    Column(Modifier.fillMaxWidth()) {
        // One control row: quality cycles low -> medium -> high, the count is a
        // plus/minus stepper (1..5), and the render button is an icon.
        Row(verticalAlignment = Alignment.CenterVertically) {
            // quality: one chip, three letters, same chrome as every other chip
            Chip(
                label = when (vm.renderQuality) {
                    "low" -> "L"
                    "high" -> "H"
                    else -> "M"
                },
                active = vm.renderQuality != "medium",
                count = null,
            ) {
                vm.renderQuality = when (vm.renderQuality) {
                    "low" -> "medium"
                    "medium" -> "high"
                    else -> "low"
                }
            }
            Spacer(Modifier.width(6.dp))
            // count: a stepper drawn as ONE chip with hairline dividers, so it
            // reads as the same family as the quality chip beside it
            // the same box as Chip: same padding, same type size, so the two
            // sit at exactly the same height
            Row(
                Modifier
                    .background(t.surface, RoundedCornerShape(0.dp))
                    .border(1.dp, t.lineStrong, RoundedCornerShape(0.dp)),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "−",
                    color = if (vm.renderCount > 1) t.accentStrong else t.muted,
                    fontSize = 12.sp,
                    fontFamily = AppFont,
                    modifier = Modifier
                        .clickable { if (vm.renderCount > 1) vm.renderCount -= 1 }
                        .padding(horizontal = 11.dp, vertical = 6.dp),
                )
                Text(
                    vm.renderCount.toString(),
                    color = t.text,
                    fontSize = 12.sp,
                    fontFamily = AppFont,
                )
                Text(
                    "+",
                    color = if (vm.renderCount < 5) t.accentStrong else t.muted,
                    fontSize = 12.sp,
                    fontFamily = AppFont,
                    modifier = Modifier
                        .clickable { if (vm.renderCount < 5) vm.renderCount += 1 }
                        .padding(horizontal = 11.dp, vertical = 6.dp),
                )
            }
            Spacer(Modifier.weight(1f))
            // render: the same bolt used for "make something", in the same
            // 28dp icon button the rest of the app uses
            SelectionIcon(
                desc = if (vm.renderBusy) "rendering" else "render ${vm.renderCount} samples",
                onClick = { if (!vm.renderBusy) vm.renderPreview() },
            ) {
                if (vm.renderBusy) {
                    PulseText("…", t.accentStrong)
                } else {
                    RenderGlyph(t.accentStrong, Modifier.size(18.dp))
                }
            }
        }
        if (vm.renderError.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            Text(vm.renderError, color = t.danger, fontSize = 12.sp, fontFamily = AppFont)
        }
        if (vm.renderImages.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                vm.renderImages.forEach { name ->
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
