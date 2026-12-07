package com.niknair.tasteengine.vm

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.niknair.tasteengine.Session
import com.niknair.tasteengine.net.BriefRef
import com.niknair.tasteengine.net.Api
import com.niknair.tasteengine.net.ApiException
import com.niknair.tasteengine.net.Brief
import com.niknair.tasteengine.net.BriefParse
import com.niknair.tasteengine.net.CleanupGroup
import com.niknair.tasteengine.net.Followup
import com.niknair.tasteengine.net.FrameVaultHit
import com.niknair.tasteengine.net.ItemCard
import com.niknair.tasteengine.net.Parse
import com.niknair.tasteengine.net.Spark
import com.niknair.tasteengine.net.SparkParse
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import kotlin.random.Random

data class GridState(
    val items: List<ItemCard> = emptyList(),
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val hasMore: Boolean = true,
    val total: Int = 0,
    val kind: String = "",
    val source: String = "",
    val hue: String = "",
    val tag: String = "",
    val q: String = "",
    val sort: String = "random",
    val seed: Int = Random.nextInt(),
    val offset: Int = 0,
    val error: String? = null,
    val authError: Boolean = false,
)

class VaultVm(app: Application) : AndroidViewModel(app) {
    companion object {
        const val PAGE = 48
        const val SEARCH_LIMIT = 60
    }

    // ------------------------------------------------------------- vault grid
    var grid by mutableStateOf(GridState())
        private set
    var kinds by mutableStateOf<List<Pair<String, Int>>>(emptyList())
        private set
    var sources by mutableStateOf<List<Pair<String, Int>>>(emptyList())
        private set
    var hues by mutableStateOf<List<Pair<String, Int>>>(emptyList())
        private set
    var tags by mutableStateOf<List<Pair<String, Int>>>(emptyList())
        private set
    var gridColumns by mutableStateOf(Session.gridColumns)
        private set

    // -------------------------------------------------------------- followups
    var followups by mutableStateOf<List<Followup>>(emptyList())
        private set
    var followupStatus by mutableStateOf("open")
        private set
    var followupsLoading by mutableStateOf(false)
        private set

    // ------------------------------------------------------------------ trash
    var trashItems by mutableStateOf<List<ItemCard>>(emptyList())
        private set
    var trashDays by mutableStateOf(30)
        private set
    var trashLoading by mutableStateOf(false)
        private set

    // ---------------------------------------------------------------- cleanup
    var cleanupGroups by mutableStateOf<List<CleanupGroup>>(emptyList())
        private set
    var cleanupScanned by mutableStateOf(0)
        private set
    var cleanupLoading by mutableStateOf(false)
        private set
    var cleanupSelected by mutableStateOf<Set<String>>(emptySet())
        private set

    private var bootstrapped = false

    fun bootstrap() {
        if (bootstrapped) return
        bootstrapped = true
        viewModelScope.launch {
            runCatching { Api.meta() }.onSuccess { m ->
                kinds = pairs(m, "kinds")
                sources = pairs(m, "sources")
                hues = pairs(m, "hues")
                tags = pairs(m, "tags").take(60)
            }
            load(reset = true)
            loadFollowups("open")
        }
    }

    // ================================================================= grid

    fun reload() {
        grid = grid.copy(seed = Random.nextInt())
        load(reset = true)
    }

    fun setKind(kind: String) {
        grid = grid.copy(kind = kind, offset = 0)
        load(reset = true)
    }

    fun setSource(source: String) {
        grid = grid.copy(source = source, offset = 0)
        load(reset = true)
    }

    fun setHue(hue: String) {
        grid = grid.copy(hue = hue, offset = 0)
        load(reset = true)
    }

    fun setTag(tag: String) {
        grid = grid.copy(tag = tag, offset = 0)
        load(reset = true)
    }

    fun clearFilters() {
        grid = grid.copy(kind = "", source = "", hue = "", tag = "", offset = 0)
        load(reset = true)
    }

    fun activeFilterCount(): Int =
        listOf(grid.kind, grid.source, grid.hue, grid.tag).count { it.isNotEmpty() }

    fun setSort(sort: String) {
        grid = grid.copy(sort = sort, offset = 0, seed = Random.nextInt())
        load(reset = true)
    }

    fun changeGridColumns(n: Int) {
        Session.setGridColumns(n)
        gridColumns = Session.gridColumns
    }

    /** Flip 2 -> 3 -> 4 -> 1 -> 2 (regular -> dense -> denser -> exploded). */
    fun cycleGridColumns() {
        val order = listOf(2, 3, 4, 1)
        val i = order.indexOf(gridColumns).let { if (it < 0) 0 else it }
        changeGridColumns(order[(i + 1) % order.size])
    }

    /** Cache the tapped card so the detail hero paints instantly. */
    var detailStub by mutableStateOf<ItemCard?>(null)
        private set

    fun primeDetailStub(id: String) {
        detailStub = grid.items.firstOrNull { it.id == id }
    }

    var darkTheme by mutableStateOf(Session.darkTheme)
        private set

    fun setDark(d: Boolean) {
        Session.setDark(d)
        darkTheme = d
    }

    fun toggleTheme() {
        setDark(!darkTheme)
    }

    fun submitSearch(q: String) {
        grid = grid.copy(q = q.trim(), offset = 0)
        load(reset = true)
    }

    fun clearSearch() {
        submitSearch("")
    }

    fun loadMore() {
        val s = grid
        if (s.loading || !s.hasMore) return
        load(reset = false)
    }

    fun load(reset: Boolean) {
        val s = grid
        if (s.loading && !reset) return
        val offset = if (reset) 0 else s.offset
        val page = if (s.q.isNotEmpty()) SEARCH_LIMIT else PAGE
        grid = s.copy(loading = true, refreshing = reset && s.items.isNotEmpty(), error = null)
        viewModelScope.launch {
            try {
                val resp = if (s.q.isNotEmpty()) {
                    Api.search(
                        q = s.q,
                        limit = page,
                        offset = offset,
                        kind = s.kind,
                        source = s.source,
                        hue = s.hue,
                        tag = s.tag,
                    )
                } else {
                    Api.items(
                        offset = offset,
                        limit = page,
                        kind = s.kind,
                        source = s.source,
                        hue = s.hue,
                        tag = s.tag,
                        sort = s.sort,
                        seed = s.seed,
                    )
                }
                val newItems = Parse.cards(resp.optJSONArray("items"))
                val base = if (reset) emptyList() else grid.items
                val seen = HashSet<String>()
                val merged = (base + newItems).filter { seen.add(it.id) }
                grid = grid.copy(
                    items = merged,
                    loading = false,
                    refreshing = false,
                    hasMore = resp.optBoolean("has_more", false),
                    total = resp.optInt("total", merged.size),
                    offset = offset + page,
                    error = null,
                    authError = false,
                )
            } catch (e: ApiException) {
                grid = grid.copy(
                    loading = false,
                    refreshing = false,
                    error = e.message ?: "request failed",
                    authError = e.code == 401,
                )
            } catch (e: Exception) {
                grid = grid.copy(
                    loading = false,
                    refreshing = false,
                    error = e.message ?: "load failed",
                )
            }
        }
    }

    fun quickSave(
        text: String,
        title: String,
        file: File?,
        mime: String,
        onDone: (String) -> Unit,
        onError: (String) -> Unit,
    ) {
        viewModelScope.launch {
            try {
                val resp = if (file != null) {
                    Api.saveNoteWithFile(text, title, file, mime)
                } else {
                    Api.saveNote(text, title)
                }
                val id = resp.optString("id")
                load(reset = true)
                onDone(id)
            } catch (e: Exception) {
                onError(e.message ?: "save failed")
            }
        }
    }

    fun deleteItem(id: String, onDone: () -> Unit = {}) {
        viewModelScope.launch {
            runCatching { Api.deleteItem(id) }
            grid = grid.copy(items = grid.items.filterNot { it.id == id })
            onDone()
        }
    }

    fun refreshItem(id: String, onReload: () -> Unit = {}) {
        viewModelScope.launch {
            runCatching { Api.refreshItem(id) }
            // The refresh handler returns the instant it spawns the background
            // thread, so the first poll can still read the OLD done/failed
            // until the worker flips it to 'pending'. Only reload once the
            // status has actually advanced past the pre-POST snapshot (a
            // change, or after 'pending' was seen) — never on a stale no-op
            // read. ~2 min safety cap; re-explain can outlast a fixed delay.
            val prior = runCatching { Api.item(id) }
                .getOrNull()?.optString("explanation_status")?.ifEmpty { null }
            var advanced = false
            var tries = 0
            while (tries < 80) {
                delay(1500)
                tries += 1
                val st = runCatching { Api.item(id) }
                    .getOrNull()?.optString("explanation_status")?.ifEmpty { null }
                if (st == "pending") { advanced = true; continue }
                if (st == "done" || st == "failed") {
                    if (advanced || st != prior) break
                    // stale done/failed from before the refresh; keep polling
                }
            }
            onReload()
        }
    }

    fun explainItem(id: String) {
        viewModelScope.launch { runCatching { Api.explainItem(id) } }
    }

    fun interact(id: String) {
        viewModelScope.launch { Api.interact(id) }
    }

    // ============================================================ followups

    var followupKind by mutableStateOf("")

    fun loadFollowups(status: String = followupStatus, kind: String = followupKind) {
        followupStatus = status
        followupKind = kind
        followupsLoading = true
        viewModelScope.launch {
            try {
                val resp = Api.followups(status, kind)
                val list = Parse.followups(resp.optJSONArray("items"))
                followups = list
            } catch (_: Exception) {
            } finally {
                followupsLoading = false
            }
        }
    }

    fun updateFollowup(id: String, status: String) {
        viewModelScope.launch {
            runCatching { Api.setFollowupStatus(id, status) }
            loadFollowups(followupStatus)
        }
    }

    /** Recipe -> wiki. The server files it and marks the follow-up done. */
    fun sendRecipeToWiki(id: String, onDone: (Boolean, String) -> Unit) {
        viewModelScope.launch {
            val res = runCatching { Api.followupWiki(id) }
            res.onSuccess { loadFollowups(followupStatus) }
            when {
                res.isSuccess -> onDone(true, "saved to the wiki")
                else -> onDone(false, res.exceptionOrNull()?.message ?: "could not save it")
            }
        }
    }

    // ================================================================ trash

    fun loadTrash() {
        trashLoading = true
        viewModelScope.launch {
            try {
                val resp = Api.trash()
                trashItems = Parse.cards(resp.optJSONArray("items"))
                trashDays = resp.optInt("trash_days", 30)
            } catch (_: Exception) {
            } finally {
                trashLoading = false
            }
        }
    }

    fun restoreTrashItem(id: String) {
        viewModelScope.launch {
            runCatching { Api.restoreTrash(id) }
            loadTrash()
            load(reset = true)
        }
    }

    fun destroyTrashItem(id: String) {
        viewModelScope.launch {
            runCatching { Api.destroyTrash(id) }
            loadTrash()
        }
    }

    fun purgeTrash() {
        viewModelScope.launch {
            runCatching { Api.purgeTrash() }
            loadTrash()
        }
    }

    fun restoreAllTrash() {
        viewModelScope.launch {
            runCatching { Api.restoreAllTrash() }
            loadTrash()
            load(reset = true)
        }
    }

    // ============================================================== cleanup

    fun loadCleanup() {
        cleanupLoading = true
        viewModelScope.launch {
            try {
                val resp = Api.cleanupGroups()
                val groups = Parse.cleanupGroups(resp)
                cleanupGroups = groups
                cleanupScanned = resp.optInt("scanned")
                val sel = mutableSetOf<String>()
                for (g in groups) {
                    for (m in g.members) {
                        if (m.id != g.leader) sel.add(m.id)
                    }
                }
                cleanupSelected = sel
            } catch (_: Exception) {
            } finally {
                cleanupLoading = false
            }
        }
    }

    fun toggleCleanupSelection(id: String) {
        cleanupSelected = if (cleanupSelected.contains(id)) {
            cleanupSelected - id
        } else {
            cleanupSelected + id
        }
    }

    fun clearCleanupSelection() {
        cleanupSelected = emptySet()
    }

    fun cleanupDeleteSelected(onDone: (Int) -> Unit) {
        val ids = cleanupSelected.toList()
        if (ids.isEmpty()) return
        viewModelScope.launch {
            val deleted = runCatching { Api.cleanupDelete(ids).optInt("deleted") }.getOrDefault(0)
            loadCleanup()
            load(reset = true)
            onDone(deleted)
        }
    }

    fun cleanupDeleteType(channel: String, onDone: (Int) -> Unit) {
        viewModelScope.launch {
            val deleted = runCatching { Api.cleanupDeleteType(channel).optInt("deleted") }.getOrDefault(0)
            loadCleanup()
            load(reset = true)
            onDone(deleted)
        }
    }

    // =============================================================== inspire

    var brief by mutableStateOf<Brief?>(null)
        private set
    var briefLoading by mutableStateOf(false)
        private set
    var briefError by mutableStateOf<String?>(null)
        private set
    var briefAbout by mutableStateOf("")
        private set
    var briefJobId by mutableStateOf<String?>(null)

    /** "brief" (one build) or "sparks" (a spread of one-liners). The mode is the
     *  owner's only extra choice; the fast path stays one brief. */
    var inspireMode by mutableStateOf("brief")

    /** A finished sparks run. Empty for a brief, so the screen can branch on it. */
    var sparks by mutableStateOf<List<Spark>>(emptyList())
    /** The sparks job's own refs, so each card can draw the pictures it cites. */
    var sparkRefs by mutableStateOf<List<BriefRef>>(emptyList())
        private set

    /** Bumped whenever the shown run is dropped or replaced. A poll loop from an
     *  abandoned run checks it before every write, so a late response can never
     *  repaint a screen the user already left. */
    private var briefGen = 0

    /** Ask for a build brief. Empty about = the server picks an idea from the vault. */
    fun runBrief(about: String, seedIds: List<String> = emptyList(), mode: String = inspireMode) {
        if (briefLoading) return
        val gen = ++briefGen
        briefAbout = about
        briefLoading = true
        briefError = null
        brief = null
        sparks = emptyList()
        briefJobId = null
        renderImages = emptyList()
        renderError = ""
        renderBusy = false
        inspireMode = if (mode == "sparks") "sparks" else "brief"
        // The run owns its mode. Reading vm.inspireMode inside the poll meant a
        // chip tap mid-run could parse a brief result as sparks.
        val runMode = inspireMode
        viewModelScope.launch {
            try {
                val started = Api.inspireStart(about, seedIds, mode = runMode)
                val jobId = started.optString("job_id")
                if (jobId.isEmpty()) throw IllegalStateException("no job id")
                if (gen != briefGen) return@launch
                briefJobId = jobId
                var tries = 0
                // 90 tries was 135s, and a brief that queues behind another job
                // blew through it and reported "timed out" for work that was
                // still running. Watch for up to ten minutes and give up
                // quietly: the grid shows the brief when the server lands it.
                while (tries < 400) {
                    delay(if (tries == 0) 900 else 1500)
                    tries += 1
                    if (gen != briefGen) return@launch
                    val job = Api.inspireStatus(jobId)
                    when (job.optString("state")) {
                        "done" -> {
                            if (runMode == "sparks") {
                                val rows = SparkParse.fromJob(job)
                                sparks = rows
                                sparkRefs = SparkParse.refsFromJob(job)
                                if (rows.isEmpty()) briefError = "the server returned no sparks"
                            } else {
                                brief = BriefParse.fromJob(job)
                                if (brief == null) briefError = "the server returned no brief"
                                // Renders live on the job, so a reopened brief shows them.
                                renderImages = brief?.renders ?: emptyList()
                            }
                            break
                        }
                        "error" -> {
                            briefError = job.optString("error").ifEmpty { "the brief failed" }
                            break
                        }
                        "missing" -> {
                            briefError = "job vanished"
                            break
                        }
                    }
                }
                if (gen == briefGen && brief == null && briefError == null) {
                    // Not an error: the job is still alive on the server. Drop
                    // back to the grid and refresh it, instead of showing a red
                    // "timed out" over work that is still being written.
                    briefJobId = null
                    loadRecentBriefs()
                }
            } catch (e: Exception) {
                if (gen == briefGen) briefError = e.message ?: "brief failed"
            } finally {
                if (gen == briefGen) briefLoading = false
            }
        }
    }

    // ---- inspire gallery: finished briefs, newest first

    var recentBriefs by mutableStateOf<List<RecentBrief>>(emptyList())
        private set
    var recentLoading by mutableStateOf(false)
        private set

    fun loadRecentBriefs() {
        if (recentLoading) return
        recentLoading = true
        viewModelScope.launch {
            try {
                val data = Api.inspireRecent(30)
                val arr = data.optJSONArray("jobs") ?: JSONArray()
                val out = mutableListOf<RecentBrief>()
                for (i in 0 until minOf(arr.length(), 30)) {
                    val j = arr.optJSONObject(i) ?: continue
                    val slop = j.optJSONObject("slop")
                    out.add(
                        RecentBrief(
                            jobId = j.optString("job_id"),
                            title = j.optString("title"),
                            about = j.optString("about"),
                            kind = j.optString("kind"),
                            score = slop?.optInt("score", -1) ?: -1,
                            band = slop?.optString("band") ?: "",
                            thumb = j.optString("thumb"),
                            render = j.optString("render"),
                            aspect = j.optDouble("aspect", 0.0).toFloat(),
                            mode = j.optString("mode"),
                            updatedAt = j.optString("updated_at"),
                        )
                    )
                }
                recentBriefs = out
            } catch (_: Exception) {
            } finally {
                recentLoading = false
            }
        }
    }

    fun deleteRecentBriefs(jobIds: List<String>, onDone: (Int) -> Unit) {
        val ids = jobIds.distinct()
        if (ids.isEmpty()) return
        viewModelScope.launch {
            val deleted = runCatching { Api.inspireDelete(ids).optInt("deleted") }.getOrDefault(0)
            recentBriefs = recentBriefs.filterNot { it.jobId in ids }
            loadRecentBriefs()
            onDone(deleted)
        }
    }

    /** Open one of the earlier briefs straight from its finished job. */
    fun openBriefJob(jobId: String) {
        if (jobId.isEmpty() || briefLoading) return
        val gen = ++briefGen
        briefLoading = true
        briefError = null
        viewModelScope.launch {
            try {
                val job = Api.inspireStatus(jobId)
                if (gen != briefGen) return@launch
                if (job.optString("state") != "done") throw IllegalStateException("that brief is not ready")
                val about = job.optJSONObject("result")?.optString("about") ?: ""
                val rows = SparkParse.fromJob(job)
                if (rows.isNotEmpty()) {
                    briefAbout = about
                    briefJobId = jobId
                    inspireMode = "sparks"
                    sparks = rows
                    sparkRefs = SparkParse.refsFromJob(job)
                    brief = null
                } else {
                    val b = BriefParse.fromJob(job)
                        ?: throw IllegalStateException("this run is too old to reopen as a build brief")
                    briefAbout = about
                    briefJobId = jobId
                    inspireMode = "brief"
                    sparks = emptyList()
                    brief = b
                    // renders already attached to the job belong on screen too:
                    // opening a brief that had samples showed an empty section
                    renderImages = b.renders
                }
            } catch (e: Exception) {
                if (gen == briefGen) briefError = e.message ?: "could not open that brief"
            } finally {
                if (gen == briefGen) briefLoading = false
            }
        }
    }

    // ---- renders for the shown brief. Held here, not in the composable: the
    // brief list recomposes while a render runs, and local `remember` state was
    // lost on every recomposition (the section appeared to collapse itself).
    var renderBusy by mutableStateOf(false)
        private set
    var renderImages by mutableStateOf<List<String>>(emptyList())
        private set
    var renderError by mutableStateOf("")
        private set

    /** Render 2 samples for the shown brief. The server derives the direction. */
    /** Render controls: quality cycles low -> medium -> high, count is 1..5. */
    var renderQuality by mutableStateOf("medium")
    var renderCount by mutableStateOf(2)

    fun renderPreview() {
        val id = briefJobId ?: return
        if (renderBusy) return
        renderBusy = true
        renderError = ""
        val quality = renderQuality
        val count = renderCount.coerceIn(1, 5)
        viewModelScope.launch {
            try {
                val started = Api.inspireJobPreview(id, count, quality)
                val pid = started.optString("job_id")
                if (pid.isEmpty()) throw IllegalStateException("no render job")
                var tries = 0
                while (tries < 60) {
                    delay(1600)
                    tries += 1
                    val job = Api.previewStatus(pid)
                    when (job.optString("state")) {
                        "done" -> {
                            val arr = job.optJSONObject("result")?.optJSONArray("images") ?: JSONArray()
                            val got = (0 until arr.length()).map { arr.optString(it) }.filter { it.isNotEmpty() }
                            if (got.isNotEmpty()) renderImages = renderImages + got
                            break
                        }
                        "error" -> {
                            renderError = "render failed: " + job.optString("error").ifEmpty { "unknown" }
                            break
                        }
                        "missing" -> {
                            renderError = "render job vanished"
                            break
                        }
                    }
                }
                if (renderError.isEmpty() && renderImages.isEmpty()) renderError = "render timed out — try again"
            } catch (e: Exception) {
                renderError = "render failed: " + (e.message ?: "unknown")
            } finally {
                renderBusy = false
            }
        }
    }

    /** Markdown of the current brief, for the copy button. */
    suspend fun briefMarkdown(): String {
        val id = briefJobId ?: return ""
        return runCatching { Api.briefMarkdown(id) }.getOrDefault("")
    }

    /** Self-contained HTML of the current brief, for the export share sheet. */
    suspend fun briefHtml(): String {
        val id = briefJobId ?: return ""
        return runCatching { Api.briefHtml(id) }.getOrDefault("")
    }

    // ---- seeds handed over from a post or a selection, consumed by the inspire tab

    var pendingSeeds by mutableStateOf<List<String>>(emptyList())
    /** Mode + ask chosen on the steer sheet, picked up with the seeds. */
    private var pendingMode: String = "brief"
    private var pendingAbout: String = ""
        private set

    /** Queue post ids to build a brief around; the inspire tab fires as soon as it shows. */
    /** Hand a seed set (and the mode the user picked on the steer sheet) to the
     *  inspire tab. Seeds no longer imply one build on their own. */
    fun seedInspire(ids: List<String>, mode: String = "brief", about: String = "") {
        if (ids.isNotEmpty()) {
            pendingSeeds = ids.distinct().take(200)
            pendingMode = if (mode == "sparks") "sparks" else "brief"
            pendingAbout = about.trim()
        }
    }

    fun consumeSeedMode(): String {
        val m = pendingMode
        pendingMode = "brief"
        return m
    }

    fun consumeSeedAbout(): String {
        val a = pendingAbout
        pendingAbout = ""
        return a
    }

    fun consumeSeeds(): List<String> {
        val s = pendingSeeds
        pendingSeeds = emptyList()
        return s
    }

    /** True while a brief or a sparks run is on screen over the inspire grid.
     *  Back must close THIS, not fall through to the posts tab. */
    val resultOpen: Boolean
        get() = brief != null || sparks.isNotEmpty() || briefError != null || briefLoading

    /** Drop the shown brief (or sparks run) so the ask box comes back. */
    fun clearBrief() {
        briefGen += 1          // abandon any in-flight run
        briefLoading = false
        brief = null
        // A sparks run lives beside the brief, not inside it: leaving it set
        // made back on a spark result jump to posts AND kept the old run on
        // screen the next time the inspire tab was opened.
        sparks = emptyList()
        sparkRefs = emptyList()
        inspireMode = "brief"
        briefError = null
        briefAbout = ""
        briefJobId = null
        renderImages = emptyList()
        renderError = ""
        renderBusy = false
    }

    private fun pairs(o: JSONObject, key: String): List<Pair<String, Int>> {
        val a = o.optJSONArray(key) ?: return emptyList()
        val out = mutableListOf<Pair<String, Int>>()
        for (i in 0 until a.length()) {
            val p = a.optJSONArray(i) ?: continue
            val name = p.optString(0)
            if (name.isNotEmpty()) out.add(name to p.optInt(1))
        }
        return out
    }
}
/** One row of the Inspire gallery: a finished brief, already scored. */
data class RecentBrief(
    val jobId: String,
    val title: String,
    val about: String,
    val kind: String,
    val score: Int,
    val band: String,
    val thumb: String,
    /** Newest generated render for this brief, "" when none was made. */
    val render: String = "",
    /** Real aspect of the first reference's cover, clamped server-side; 0 = unknown. */
    val aspect: Float = 0f,
    /** "brief" or "sparks" — the job's own mode. */
    val mode: String = "",
    val updatedAt: String,
)
