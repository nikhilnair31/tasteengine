package com.niknair.tasteengine.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.staggeredgrid.LazyVerticalStaggeredGrid
import androidx.compose.foundation.lazy.staggeredgrid.StaggeredGridCells
import androidx.compose.foundation.lazy.staggeredgrid.items as staggeredItems
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Done
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.niknair.tasteengine.LocalTaste
import com.niknair.tasteengine.AppFont
import com.niknair.tasteengine.net.Api
import com.niknair.tasteengine.net.Followup
import com.niknair.tasteengine.vm.VaultVm

/**
 * Follow-ups use the same card grid as the posts tab: the saved image IS the card,
 * with a small scrim for the title. The done/dismiss actions sit on the card itself.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun FollowupsScreen(
    vm: VaultVm,
    openDetail: (String) -> Unit,
) {
    val t = LocalTaste.current
    val focus = LocalFocusManager.current
    LaunchedEffect(Unit) { vm.loadFollowups() }
    var showFilter by remember { mutableStateOf(false) }
    var showSheet by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf<Set<String>>(emptySet()) }
    // client-side search, same fields the web filters (title/why/kind/item title)
    var query by remember { mutableStateOf("") }
    val shown = remember(vm.followups, query) {
        val q = query.trim().lowercase()
        if (q.isBlank()) vm.followups else vm.followups.filter { f ->
            listOf(f.title, f.why, f.kind, f.itemTitle).any { it.lowercase().contains(q) }
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(t.field)
            .statusBarsPadding(),
    ) {
        PullToRefreshBox(
            isRefreshing = vm.followupsLoading && vm.followups.isNotEmpty(),
            onRefresh = { vm.loadFollowups() },
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            Box(
                Modifier
                    .fillMaxSize()
                    .background(t.field),
            ) {
                when {
                    vm.followupsLoading && vm.followups.isEmpty() -> ShimmerGrid(columns = vm.gridColumns)
                    vm.followups.isEmpty() -> NoteBlock(
                        if (vm.followupStatus == "open") "no open follow-ups — everything handled" else "nothing here",
                    )
                    shown.isEmpty() -> NoteBlock("no follow-ups match this filter.")
                    else -> LazyVerticalStaggeredGrid(
                        columns = StaggeredGridCells.Fixed(vm.gridColumns),
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 20.dp),
                        verticalItemSpacing = 10.dp,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        staggeredItems(shown, key = { it.id }) { f ->
                            FollowupTile(
                                f = f,
                                selected = f.id in selected,
                                onClick = {
                                    if (selected.isEmpty()) {
                                        if (f.itemId.isNotEmpty()) openDetail(f.itemId)
                                    } else {
                                        selected = if (f.id in selected) selected - f.id else selected + f.id
                                    }
                                },
                                onLongPress = {
                                    selected = if (f.id in selected) selected - f.id else selected + f.id
                                },
                                onDone = { vm.updateFollowup(f.id, "done") },
                                onDismiss = { vm.updateFollowup(f.id, "dismissed") },
                                onReopen = { vm.updateFollowup(f.id, "open") },
                            )
                        }
                    }
                }
            }
        }
        if (selected.isNotEmpty()) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(BottomBarHeight)
                    .background(t.surface)
                    .padding(start = 14.dp, end = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "${selected.size} selected",
                    color = t.accentStrong,
                    fontSize = 12.sp,
                    fontFamily = AppFont,
                )
                Spacer(Modifier.weight(1f))
                FlatButton("all", ghost = true, onClick = {
                    selected = vm.followups.map { it.id }.toSet()
                })
                Spacer(Modifier.width(6.dp))
                // same glyph as the follow-ups tab, so the action reads as "done"
                ToolIcon(active = false, onClick = {
                    selected.forEach { vm.updateFollowup(it, "done") }
                    selected = emptySet()
                }, desc = "mark done") {
                    Icon(Icons.Default.Done, contentDescription = null, tint = t.accentStrong, modifier = Modifier.size(20.dp))
                }
                Spacer(Modifier.width(2.dp))
                ToolIcon(active = false, onClick = {
                    selected.forEach { vm.updateFollowup(it, "dismissed") }
                    selected = emptySet()
                }, desc = "dismiss") {
                    Icon(Icons.Default.Close, contentDescription = null, tint = t.text, modifier = Modifier.size(20.dp))
                }
                Spacer(Modifier.width(6.dp))
                FlatButton("cancel", ghost = true, onClick = { selected = emptySet() })
            }
        } else Row(
            // posts-bar furniture: the vault search field filters the loaded
            // follow-ups client-side, hamburger opens status/kind
            Modifier
                .fillMaxWidth()
                .height(BottomBarHeight)
                .background(t.surface)
                .padding(start = 10.dp, end = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SearchRow(
                value = query,
                onValueChange = { query = it },
                // the website's own placeholder for this box
                placeholder = "search the vault…",
                focused = false,
                onFocusChange = { },
                onSubmit = { focus.clearFocus() },
                onClear = { query = "" },
                modifier = Modifier
                    .weight(1f)
                    .height(38.dp),
            )
            Spacer(Modifier.width(6.dp))
            ToolIcon(active = showSheet, onClick = { showSheet = true }, desc = "view and filters") {
                HamburgerGlyph(if (showSheet) t.accentStrong else t.text)
            }
        }
    }

    if (showSheet) {
        // follow-up status + kind live in the sheet now that the funnel is gone
        val kinds = remember(vm.followups) {
            vm.followups.groupingBy { it.kind }.eachCount().entries
                .sortedByDescending { it.value }
                .map { it.key to it.value }
                .take(8)
        }
        ViewSheet(
            vm = vm,
            onDismiss = { showSheet = false },
            extra = {
                SectionLabel("status")
                Spacer(Modifier.height(6.dp))
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    listOf("open", "done", "dismissed").forEach { st ->
                        Chip(st, active = vm.followupStatus == st, count = null) {
                            showSheet = false
                            vm.loadFollowups(st)
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
                SectionLabel("kind")
                Spacer(Modifier.height(6.dp))
                // one sideways line, exactly like the sort row
                Row(
                    Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Chip("all", active = vm.followupKind == "", count = null) {
                        showSheet = false
                        vm.loadFollowups(vm.followupStatus, "")
                    }
                    kinds.forEach { (k, n) ->
                        Chip(k, active = vm.followupKind == k, count = n) {
                            showSheet = false
                            vm.loadFollowups(vm.followupStatus, if (vm.followupKind == k) "" else k)
                        }
                    }
                }
            },
        )
    }

    if (showFilter) {
        FollowupFilterSheet(
            current = vm.followupStatus,
            currentKind = vm.followupKind,
            kinds = vm.followups
                .groupingBy { it.kind }
                .eachCount()
                .entries
                .sortedByDescending { it.value }
                .map { it.key to it.value },
            onDismiss = { showFilter = false },
            onPick = { st ->
                showFilter = false
                vm.loadFollowups(st)
            },
            onPickKind = { k ->
                showFilter = false
                vm.loadFollowups(vm.followupStatus, k)
            },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun FollowupFilterSheet(
    current: String,
    currentKind: String,
    kinds: List<Pair<String, Int>>,
    onDismiss: () -> Unit,
    onPick: (String) -> Unit,
    onPickKind: (String) -> Unit,
) {
    val t = LocalTaste.current
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = t.surface,
        dragHandle = null,
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .padding(start = 18.dp, end = 18.dp, top = 20.dp, bottom = 30.dp),
        ) {
            SectionLabel("status")
            Spacer(Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf("open", "done", "dismissed").forEach { st ->
                    Chip(st, active = current == st, count = null) { onPick(st) }
                }
            }
            Spacer(Modifier.height(16.dp))
            SectionLabel("kind")
            Spacer(Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Chip("all", active = currentKind == "", count = null) {
                    onPickKind("")
                }
                // two rows max, strongest kinds first
                kinds.take(8).forEach { (k, n) ->
                    Chip(k, active = currentKind == k, count = n) {
                        onPickKind(if (currentKind == k) "" else k)
                    }
                }
            }
        }
    }
}

@Composable
private fun FollowupTile(
    f: Followup,
    selected: Boolean,
    onClick: () -> Unit,
    onLongPress: () -> Unit,
    onDone: () -> Unit,
    onDismiss: () -> Unit,
    onReopen: () -> Unit,
) {
    val t = LocalTaste.current
    Column(
        Modifier
            .fillMaxWidth()
            .background(t.surface)
            .border(
                if (selected) 1.5.dp else 1.dp,
                if (selected) t.accentStrong else t.line,
                RoundedCornerShape(0.dp),
            )
            .combinedClickable(onClick = onClick, onLongClick = onLongPress),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(f.aspect)
                .background(t.surface2),
        ) {
            if (f.itemThumb.isNotEmpty()) {
                AsyncImage(
                    model = Api.mediaUrl(f.itemThumb),
                    contentDescription = f.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                Text(
                    f.title.ifEmpty { f.kind }.take(80),
                    color = t.muted,
                    fontSize = 11.sp,
                    fontFamily = AppFont,
                    maxLines = 4,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(9.dp),
                )
            }
            Box(
                Modifier
                    .align(Alignment.TopStart)
                    .background(t.surface)
                    .border(1.dp, t.line, RoundedCornerShape(0.dp))
                    .padding(horizontal = 5.dp, vertical = 3.dp),
            ) {
                Mark(f.kind, color = t.accentStrong)
            }
            if (selected) {
                Box(
                    Modifier
                        .matchParentSize()
                        .background(t.accentStrong.copy(alpha = 0.28f)),
                )
            }
        }
        // full-width actions: 44dp tall, half the card each, real touch targets
        Row(Modifier.fillMaxWidth().height(44.dp)) {
            if (f.status == "open") {
                TileAction(Icons.Default.Done, "mark done", t.accentStrong, onDone, Modifier.weight(1f))
                Box(Modifier.width(1.dp).fillMaxHeight().background(t.line))
                TileAction(Icons.Default.Close, "dismiss", t.muted, onDismiss, Modifier.weight(1f))
            } else {
                TileAction(Icons.Default.Refresh, "reopen", t.muted, onReopen, Modifier.fillMaxWidth())
            }
        }
    }
}

@Composable
private fun TileAction(
    icon: ImageVector,
    desc: String,
    tint: Color,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = LocalTaste.current
    Box(
        modifier
            .fillMaxHeight()
            .background(t.surface2)
            .clickable { onClick() },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = desc, tint = tint, modifier = Modifier.size(19.dp))
    }
}
