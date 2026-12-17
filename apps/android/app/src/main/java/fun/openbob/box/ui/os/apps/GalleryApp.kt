package `fun`.openbob.box.ui.os.apps

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import `fun`.openbob.box.os.Catalog
import `fun`.openbob.box.os.OsModel
import `fun`.openbob.box.os.Surface
import `fun`.openbob.box.ui.LocalBobTime
import `fun`.openbob.box.ui.os.CONTENT_W
import `fun`.openbob.box.ui.os.EmptyState
import `fun`.openbob.box.ui.os.OsColor
import `fun`.openbob.box.ui.os.OsIcons
import `fun`.openbob.box.ui.os.OsLayout
import `fun`.openbob.box.ui.os.OsShape
import `fun`.openbob.box.ui.os.OsSpace
import `fun`.openbob.box.ui.os.WantsImmersive
import `fun`.openbob.box.ui.os.components.OsButton
import `fun`.openbob.box.ui.os.components.OsButtonStyle
import kotlinx.coroutines.delay

/**
 * Photos (row 39.1): the household's photos in a grid ([GalleryRepo]: Bob's selfies and Camera shots, the owner's uploads
 * once they opt in), one full screen with a swipe to the next, and a slideshow. Removing one is a grown-up's
 * (Catalog.PHOTO_DELETE asks the sum); a guest may look but never remove (D31).
 */
@Composable
internal fun GalleryApp(os: OsModel, onGo: (String, String?) -> Unit) {
    val repo = LocalBobApps.current.gallery
    if (repo == null) {
        EmptyState(EMPTY, EMPTY_HINT)
        return
    }
    val page = (os.top as? Surface.App)?.pages?.lastOrNull()
    val slideshow = Gallery.isSlideshow(page)
    LaunchedEffect(repo, slideshow) { if (slideshow) repo.refreshSlides() else repo.refresh() }
    val state by (if (slideshow) repo.slides else repo.state).collectAsState()
    val hidden by repo.hidden.collectAsState()
    val photos = remember(state.photos, hidden) { Gallery.shown(state.photos, hidden) }
    when {
        photos.isEmpty() -> if (!state.loading) EmptyState(EMPTY, EMPTY_HINT)
        Gallery.isSlideshow(page) || Gallery.photoOf(page) != null -> {
            val start = photos.indexOfFirst { it.id == Gallery.photoOf(page) }.coerceAtLeast(0)
            PhotoViewer(photos, start, Gallery.isSlideshow(page), repo, onDelete = { id: String -> onGo(Catalog.PHOTO_DELETE, id) }.takeIf { os.allowed(Catalog.PHOTO_DELETE) })
        }
        else -> PhotoGrid(photos, repo, onGo)
    }
}

/** The grid, newest first, under its one action: the slideshow. */
@Composable
private fun PhotoGrid(photos: List<GalleryPhoto>, repo: PhotoSource, onGo: (String, String?) -> Unit) {
    Column(Modifier.padding(start = OsLayout.MARGIN.dp, top = OsSpace.s8).width(CONTENT_W.dp), verticalArrangement = Arrangement.spacedBy(OsSpace.s16)) {
        OsButton(SLIDESHOW, { onGo(PHOTOS, Gallery.SLIDESHOW) }, style = OsButtonStyle.QUIET)
        LazyVerticalGrid(GridCells.Adaptive(OsLayout.PHOTO.dp), horizontalArrangement = Arrangement.spacedBy(OsLayout.GRID_GAP.dp),
            verticalArrangement = Arrangement.spacedBy(OsLayout.GRID_GAP.dp), contentPadding = PaddingValues(bottom = OsSpace.s24)) {
            items(photos, key = { it.id }) { p ->
                Photo(p.id, repo, THUMB_PX, ContentScale.Crop, Modifier
                    .aspectRatio(1f)
                    .clip(OsShape.large)
                    .background(OsColor.tile)
                    .clickable(role = Role.Image, onClickLabel = OPEN) { onGo(PHOTOS, Gallery.photoPage(p.id)) })
            }
        }
    }
}

/** One photo at a time, a swipe to the next (round the ends); the slideshow moves on by itself. Back goes to the grid. */
@Composable
internal fun PhotoViewer(photos: List<GalleryPhoto>, start: Int, slideshow: Boolean, repo: PhotoSource, onDelete: ((String) -> Unit)?) {
    val pager = rememberPagerState(initialPage = start) { photos.size }
    var playing by rememberSaveable { mutableStateOf(slideshow) }
    // The slideshow's controls go after CONTROLS_MS without a touch and any touch brings them back; a pinned render
    // (LocalBobTime) shows the page its age after it opened.
    val pinned = LocalBobTime.current
    val clock: () -> Long = remember(pinned) { if (pinned != null) { { pinned.t } } else { { SystemClock.uptimeMillis() } } }
    var touchedAt by remember { mutableLongStateOf(pinned?.let { it.t - it.age } ?: clock()) }
    var touches by remember { mutableIntStateOf(0) }
    var now by remember { mutableLongStateOf(clock()) }
    LaunchedEffect(touches) {
        now = clock()
        // A photo page keeps its controls; a pinned render stays as it is.
        if (!slideshow || pinned != null) return@LaunchedEffect
        val left = Gallery.CONTROLS_MS - (now - touchedAt)
        if (left <= 0) return@LaunchedEffect
        delay(left)
        now = maxOf(clock(), touchedAt + Gallery.CONTROLS_MS)
    }
    val controls = Gallery.controls(slideshow, touchedAt, now)
    val immersive = Gallery.immersive(slideshow, touchedAt, now)
    if (immersive) WantsImmersive(PHOTOS)
    LaunchedEffect(playing, pager.currentPage, photos.size) {
        if (!playing || photos.size < 2) return@LaunchedEffect
        delay(Gallery.SLIDE_MS)
        pager.animateScrollToPage(Gallery.step(pager.currentPage, +1, photos.size))
    }
    Box(Modifier.fillMaxSize().pointerInput(Unit) {
        awaitPointerEventScope { while (true) { awaitPointerEvent(PointerEventPass.Initial); touchedAt = clock(); touches++ } }
    }) {
        HorizontalPager(pager, Modifier.fillMaxSize(), key = { photos[it].id }) { i ->
            // Immersive: edge to edge, cropped to fill and centred; otherwise the whole photo inside the app's margins.
            Photo(photos[i].id, repo, FULL_PX, if (immersive) ContentScale.Crop else ContentScale.Fit,
                if (immersive) Modifier.fillMaxSize() else Modifier.fillMaxSize().padding(horizontal = OsLayout.MARGIN.dp))
        }
        AnimatedVisibility(controls, Modifier.align(Alignment.BottomCenter), enter = fadeIn(), exit = fadeOut()) {
            Row(Modifier.padding(bottom = OsSpace.s16), horizontalArrangement = Arrangement.spacedBy(OsSpace.s24)) {
                RoundAction(if (playing) OsIcons.pause else OsIcons.play, if (playing) PAUSE else SLIDESHOW, { playing = !playing })
                if (onDelete != null) RoundAction(OsIcons.trash, DELETE, { photos.getOrNull(pager.currentPage)?.let { onDelete(it.id) } })
            }
        }
    }
}

/** Photo [id] from [repo], decoded to [px]; the tile's quiet ground while it loads or when it cannot be had. */
@Composable
private fun Photo(id: String, repo: PhotoSource, px: Int, scale: ContentScale, modifier: Modifier) {
    val bitmap by produceState(repo.cached(id, px), id, px) { if (value == null) value = repo.bitmap(id, px) }
    Box(modifier) {
        bitmap?.let { Image(it.asImageBitmap(), PHOTO_LABEL, Modifier.fillMaxSize(), contentScale = scale) }
    }
}

/** Decoded sizes (pixels on the long side): a grid square, and the screen's height for one full screen. */
private const val THUMB_PX = 256
private const val FULL_PX = 1024

private const val EMPTY = "No photos yet"
private const val EMPTY_HINT = "Say “Hey Bob, take a selfie”, or open the Camera"
private const val SLIDESHOW = "Slideshow"
private const val PAUSE = "Pause"
private const val DELETE = "Remove this photo"
private const val OPEN = "Show this photo"
private const val PHOTO_LABEL = "A photo"
