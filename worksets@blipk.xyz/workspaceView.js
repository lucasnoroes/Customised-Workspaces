/*
 * Customised Workspaces extension for Gnome 3
 * This file is part of the Customised Workspaces Gnome Extension for Gnome 3
 * Copyright (C) http://github.com/blipk
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the documentation
 *    and/or other materials provided with the distribution.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
 * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
 * ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
 * LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
 * ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
 * (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 * SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

// External imports
import St from "gi://St"
import GLib from "gi://GLib"
import GObject from "gi://GObject"
import Meta from "gi://Meta"
import Pango from "gi://Pango"
import Clutter from "gi://Clutter"

import * as Main from "resource:///org/gnome/shell/ui/main.js"
import * as popupMenu from "resource:///org/gnome/shell/ui/popupMenu.js"
import * as overviewControls from "resource:///org/gnome/shell/ui/overviewControls.js"
import * as workspaceThumbnail from "resource:///org/gnome/shell/ui/workspaceThumbnail.js"
import * as workspace from "resource:///org/gnome/shell/ui/workspace.js"
import * as workspaceAnimation from "resource:///org/gnome/shell/ui/workspaceAnimation.js"
import * as workspacesView from "resource:///org/gnome/shell/ui/workspacesView.js"
// import * as layout from "resource:///org/gnome/shell/ui/layout.js"
// import * as overview from "resource:///org/gnome/shell/ui/overview.js"


// Internal imports
import { WorksetsInstance as Me } from "./extension.js"
import * as dev from "./dev.js"
import * as compat from "./compat.js"
import * as utils from "./utils.js"
import * as uiUtils from "./lib/ui/uiUtils.js"
import * as worksetBackgrounds from "./worksetBackgrounds.js"

// Space between a workspace thumbnail and its label, in pixels
const THUMBNAIL_LABEL_GAP = 4
// Style class of the thumbnails box that leaves room below the thumbnails for their labels
const THUMBNAILS_WITH_LABELS_CLASS = "worksets-thumbnails-with-labels"
const EMPTY_THUMBNAIL_OPACITY = 90 // Opacity (0 to 255) of the thumbnails of workspaces without windows
const THUMBNAIL_BADGE_MARGIN = 3 // Distance of the window count badge from the corner of the thumbnail
const THUMBNAILS_FIT_MARGIN = 2 // Pixels left free beside the thumbnails, against rounding
const THUMBNAIL_MAX_SCALE = 0.2 // Largest thumbnails, as a part of the screen, when there are few workspaces

/**
 * Layout of a workspace thumbnail with a label: the children keep their fixed places,
 * and the label goes below the thumbnail, as wide as it.
 */
const ThumbnailLabelLayout = GObject.registerClass(
    class ThumbnailLabelLayout extends Clutter.FixedLayout {
        _init( label ) {
            super._init()
            this._label = label
        }

        vfunc_allocate( container, box ) {
            super.vfunc_allocate( container, box )
            const width = box.get_width()
            const [, height] = this._label.get_preferred_height( width )
            const y1 = box.get_height() + THUMBNAIL_LABEL_GAP
            this._label.allocate( new Clutter.ActorBox( { x1: 0, y1, x2: width, y2: y1 + height } ) )
        }
    }
)

export class WorkspaceViewManager {
    constructor() {
        try {
            Me.workspaceViewManager = this
            this.injectionHandler = new utils.InjectionHandler()
            this.signals = new utils.SignalHandler()
            this.menus = []
            // Show the wallpapers again when a wallpaper finishes loading in the background (GNOME Shell 51 and later)
            this.backgrounds = new worksetBackgrounds.WorksetBackgrounds( () => {
                this.refreshDesktop()
                this.refreshOverview()
            } )

            this.thumbnailsBox = null
            this.overviewControls = null
            // Overview workspace previews (workspace.Workspace) and workspace switch animation groups
            // (workspaceAnimation.WorkspaceGroup) that exist now, with the ID of their "destroy" handler
            this.gsWorkspaces = new Map()
            this.wsGroups = new Map()
            this.wsvWorkspaces = []
            this.overviewState = 0
            this._refreshingOverview = false
            this._lastAdjustmentValue = -1
            this._lastAdjustmentIntState = -1

            // Keep track of the overview workspace previews so their background can be changed in refreshOverview()
            this.injectionHandler.add(
                workspace.Workspace.prototype, "_init",
                ( originalMethod ) =>
                    function ( metaWorkspace, monitorIndex, overviewAdjustment ) {
                        originalMethod.call( this, metaWorkspace, monitorIndex, overviewAdjustment )
                        Me.workspaceViewManager._trackOverviewWorkspace( this )
                    }
            )

            // Extra reference to the workspace views in the overview of the primary monitor, for the overlays
            this.injectionHandler.add(
                workspacesView.WorkspacesView.prototype, "_init",
                ( originalMethod ) =>
                    function ( monitorIndex, controls, scrollAdjustment, fitModeAdjustment, overviewAdjustment ) {
                        originalMethod.call( this, monitorIndex, controls, scrollAdjustment, fitModeAdjustment, overviewAdjustment )
                        if ( monitorIndex !== Main.layoutManager.primaryIndex )
                            return
                        const workspaces = this._workspaces
                        Me.workspaceViewManager.wsvWorkspaces = workspaces
                        // This handler stays connected after the extension is disabled
                        this.connect( "destroy", () => {
                            if ( Me.workspaceViewManager?.wsvWorkspaces === workspaces )
                                Me.workspaceViewManager.wsvWorkspaces = []
                        } )
                    }
            )

            // Keep track of the workspace switch animation groups, for gestures and switches from the desktop.
            // WorkspaceGroup uses a constructor, thus _createBackground() is the first method that has the workspace.
            // GNOME Shell 47 and earlier have no _createBackground() and make the background in _init().
            this.injectionHandler.add(
                workspaceAnimation.WorkspaceGroup.prototype, compat.workspaceGroupBackgroundMethod,
                ( originalMethod ) =>
                    function ( ...args ) {
                        originalMethod.call( this, ...args )
                        if ( !this._workspace )
                            return
                        const viewManager = Me.workspaceViewManager
                        viewManager._track( viewManager.wsGroups, this )
                        viewManager._refreshWorkspaceGroup( this )
                    }
            )

            this.injectionHandler.add(
                overviewControls.ControlsManager.prototype, "_init",
                ( originalMethod ) =>
                    function () {
                        originalMethod.call( this )
                        Me.workspaceViewManager.overviewControls = this
                        Me.workspaceViewManager.thumbnailsBox = this._thumbnailsBox
                    }
            )

            this.injectionHandler.add(
                workspaceThumbnail.ThumbnailsBox.prototype, "addThumbnails",
                ( originalMethod ) =>
                    function ( start, count ) {
                        originalMethod.call( this, start, count )
                        // Only the thumbnails of the primary monitor, in the overview controls. The other monitors
                        // have their own boxes, which the overview makes again each time it opens.
                        const primaryBox = Me.workspaceViewManager.overviewControls?._thumbnailsBox
                        if ( primaryBox && this !== primaryBox ) return
                        Me.workspaceViewManager.thumbnailsBox = this
                        Me.workspaceViewManager.refreshOverview()
                    }
            )

            // Re-implementation from earlier shell versions to show the desktop background in the workspace thumbnail
            this.injectionHandler.add(
                workspaceThumbnail.WorkspaceThumbnail.prototype, "_addWindowClone",
                ( originalMethod ) =>
                    function ( win ) {
                        let clone = new workspaceThumbnail.WindowClone( win )
                        clone.connect( "selected", ( o, time ) => { this.activate( time ) } )
                        clone.connect( "drag-begin", () => { Main.overview.beginWindowDrag( clone.metaWindow ) } )
                        clone.connect( "drag-cancelled", () => { Main.overview.cancelledWindowDrag( clone.metaWindow ) } )
                        clone.connect( "drag-end", () => { Main.overview.endWindowDrag( clone.metaWindow ) } )
                        clone.connect( "destroy", () => { this._removeWindowClone( clone.metaWindow ) } )
                        this._contents.add_child( clone )
                        // if ( this._windows.length == 0 ) clone.setStackAbove( this._bgManager.backgroundActor )
                        // else clone.setStackAbove( this._windows[this._windows.length - 1] )

                        if ( this._windows.length > 0 )
                            clone.setStackAbove( this._windows[this._windows.length - 1] )

                        this._windows.push( clone )
                        return clone
                    }
            )

            // GNOME destroys the thumbnails (and their background actors) when the overview is hidden
            /* hidden, hiding, showing */
            this.signals.add( Main.overview, "hidden", () => {
                // P9: Release the wallpapers that the worksets do not use any more
                this.backgrounds.prune( Me.session.Worksets )
                // P17: Reset adjustment state cache for fresh render on next overview open
                this._lastAdjustmentIntState = -1
            } )

            // Run the correct overlay update when the state adjustment hits values in overviewControls.ControlsState
            this.signals.add( Main.overview._overview._controls._stateAdjustment, "notify::value", ( adjustment ) => {
                const value = adjustment.value
                const intValue = Math.floor( value )
                const valueDecimal = value - intValue

                const ascending = value > this._lastAdjustmentValue
                this._lastAdjustmentValue = value

                if ( value > 1 && value < 2 ) {
                    if ( ascending ) { // Entering into AppGrid overview
                        if ( valueDecimal > 0.3 ) return
                        Me.workspaceViewManager.refreshOverview( 2 )
                    } else {
                        if ( valueDecimal < 0.7 ) return
                        Me.workspaceViewManager.refreshOverview( 2 )
                    }
                    return
                } else if ( value > intValue )
                    return

                if ( intValue === this._lastAdjustmentIntState ) return
                this._lastAdjustmentIntState = intValue

                Me.workspaceViewManager.refreshOverview( intValue )
            } )
            // This is needed in addition to above to ensure the correct starting overlay state with gestures
            this.injectionHandler.add(
                overviewControls.ControlsManager.prototype, "gestureBegin",
                ( originalMethod ) =>
                    function ( tracker ) {
                        originalMethod.call( this, tracker )
                        Me.workspaceViewManager.refreshOverview( 2 )
                    }
            )

            // GNOME makes the overview before the extension is enabled, and the overview can be visible
            // already (for example at login). Start with the overview actors that exist now.
            this._adoptOverviewActors()
            this.refreshOverview()
        } catch ( e ) { dev.log( e ) }
    }

    /** Starts to track the overview actors that GNOME made before the extension was enabled. */
    _adoptOverviewActors() {
        const controls = Main.overview._overview?.controls
        if ( !controls ) return

        this.overviewControls = controls
        this.thumbnailsBox = controls._thumbnailsBox ?? null

        const workspacesDisplay = controls._workspacesDisplay
        const views = workspacesDisplay?._workspacesViews ?? []
        // The primary monitor has a WorkspacesView, other monitors have a SecondaryMonitorDisplay that contains one
        views.forEach( ( view ) => {
            for ( const gsWorkspace of view._workspaces ?? view._workspacesView?._workspaces ?? [] )
                this._trackOverviewWorkspace( gsWorkspace )
        } )
        this.wsvWorkspaces = views[workspacesDisplay._primaryIndex]?._workspaces ?? []
    }

    /**
     * Records an overview workspace preview, so that refreshOverview() can show the workset wallpaper in it.
     * @param {Clutter.Actor} gsWorkspace - A workspace.Workspace
     */
    _trackOverviewWorkspace( gsWorkspace ) {
        const bgManager = gsWorkspace._background?._bgManager
        this._track( this.gsWorkspaces, gsWorkspace, () => this.backgrounds.restore( bgManager ) )
    }

    destroy() {
        try {
            this.menus.forEach( menu => { try { menu.destroy() } catch ( e ) { /* already destroyed */ } } )
            this.menus = []

            this.injectionHandler.removeAll()
            this.signals.disconnectAll()

            // Remove everything that the extension added to GNOME actors, and put the GNOME wallpapers back
            this.clearWorksetBackgrounds()
            this.backgrounds.destroy()
            this.thumbnailBoxes.forEach( thumbnailBox => {
                this._removeThumbnailLabel( thumbnailBox )
                this._untrackThumbnailWindows( thumbnailBox )
            } )
            this.thumbnailsBox?.remove_style_class_name( THUMBNAILS_WITH_LABELS_CLASS )
            if ( this.thumbnailsBox ) {
                this._stopFixingThumbnailsOverflow()
                this.thumbnailsBox._maxThumbnailScale = workspaceThumbnail.MAX_THUMBNAIL_SCALE
                delete this.thumbnailsBox.maxThumbnailScale
                this.thumbnailsBox.queue_relayout()
            }
            this.wsvWorkspaces.forEach( view => this._removeOverlay( view ) )
            for ( const trackedActors of [this.gsWorkspaces, this.wsGroups] ) {
                for ( const [actor, destroyId] of trackedActors )
                    actor.disconnect( destroyId )
                trackedActors.clear()
            }

            delete this.injectionHandler
            delete this.signals
        } catch ( e ) { dev.log( e ) }
    }

    /** The workspace thumbnails at the top of the overview. GNOME makes a new array each time the overview is shown. */
    get thumbnailBoxes() {
        return this.thumbnailsBox?._thumbnails ?? []
    }

    refreshThumbnailBoxes() {
        try {
            if ( this.thumbnailsBox ) this.thumbnailsBox.addThumbnails()
            this.refreshOverview()
        } catch ( e ) { dev.log( e ) }
    }

    /**
     * Records a GNOME actor in a map until the actor is destroyed.
     * @param {Map<Clutter.Actor, number>} trackedActors - The map, from actor to the ID of its "destroy" handler
     * @param {Clutter.Actor} actor - The actor to record
     * @param {function(): void} [onDestroy] - Called when the actor is destroyed
     */
    _track( trackedActors, actor, onDestroy = null ) {
        if ( trackedActors.has( actor ) ) return
        trackedActors.set( actor, actor.connect( "destroy", () => {
            trackedActors.delete( actor )
            onDestroy?.()
        } ) )
    }

    /** Removes the workset wallpapers from the overview and from the desktop, and puts the GNOME wallpapers back. */
    clearWorksetBackgrounds() {
        try {
            for ( const wsGroup of this.wsGroups.keys() )
                this.backgrounds.removeOwnActor( wsGroup )
            this.thumbnailBoxes.forEach( thumbnailBox => this.backgrounds.removeOwnActor( thumbnailBox ) )
            this.backgrounds.restoreAll()
        } catch ( e ) { dev.log( e ) }
    }

    get _wallpaperManagementDisabled() {
        return Me.session.activeSession.Options.DisableWallpaperManagement
    }

    /**
     * Finds the workset that is active on a workspace.
     * @param {number} workspaceIndex - Index of the workspace
     * @returns {object|undefined} The workset, or undefined if no workset is active on the workspace
     */
    _worksetForWorkspace( workspaceIndex ) {
        const workspaceMap = Me.session.workspaceMaps["Workspace" + workspaceIndex]
        if ( !workspaceMap ) return undefined
        return Me.session.Worksets.find( ( wset ) => wset.WorksetName == workspaceMap.currentWorkset )
    }

    /**
     * Gets the wallpaper for a workspace. A workspace without an active workset shows the
     * wallpaper of the default workset, the same as the desktop does.
     * @param {number} workspaceIndex - Index of the workspace
     * @returns {Meta.Background|null} The wallpaper, or null if it is not loaded yet
     */
    _backgroundForWorkspace( workspaceIndex ) {
        const workset = this._worksetForWorkspace( workspaceIndex ) ?? Me.session.DefaultWorkset
        return this.backgrounds.forWorkset( workset, Me.session.isDarkMode )
    }

    refreshDesktop() {
        try {
            for ( const wsGroup of this.wsGroups.keys() )
                this._refreshWorkspaceGroup( wsGroup )
        } catch ( e ) { dev.log( e ) }
    }

    /**
     * Shows the workset wallpaper in a workspace switch animation group.
     * @param {Clutter.Actor} wsGroup - A workspaceAnimation.WorkspaceGroup
     */
    _refreshWorkspaceGroup( wsGroup ) {
        try {
            const container = wsGroup._background
            const metaWorkspace = wsGroup.workspace ?? wsGroup._workspace
            const background = !this._wallpaperManagementDisabled && container && metaWorkspace
                ? this._backgroundForWorkspace( metaWorkspace.index() )
                : null

            if ( !background ) {
                this.backgrounds.removeOwnActor( wsGroup )
                return
            }

            // Above the GNOME wallpaper, so that GNOME can replace its wallpaper below it during the animation,
            // and below the desktop windows (for example desktop icons)
            this.backgrounds.showInOwnActor( wsGroup, container, background, {
                monitorIndex : wsGroup._monitor.index,
                siblingBelow : container._bgManager?.backgroundActor?.get_parent() ?? null,
            } )
        } catch ( e ) { dev.log( e ) }
    }

    refreshOverview( overviewState = overviewControls.ControlsState.WINDOW_PICKER ) {
        try {
            if ( !Main.overview._visible ) return

            // P1: Re-entrancy guard to prevent recursive calls
            if ( this._refreshingOverview ) return
            this._refreshingOverview = true

            try {
                const wallpaperManagementDisabled = this._wallpaperManagementDisabled

                // Room below the thumbnails for their labels
                const showThumbnailLabels = Me.session.activeSession.Options.ShowOverlayThumbnailLabels
                if ( showThumbnailLabels )
                    this.thumbnailsBox?.add_style_class_name( THUMBNAILS_WITH_LABELS_CLASS )
                else
                    this.thumbnailsBox?.remove_style_class_name( THUMBNAILS_WITH_LABELS_CLASS )
                this._setThumbnailScale()

                this.thumbnailBoxes.forEach( ( thumbnailBox, i ) => {
                    // Find active workset for thumbnailbox
                    thumbnailBox._workset = this._worksetForWorkspace( i )

                    // Thumbnail label, below the thumbnail
                    if ( thumbnailBox._workset && Me.session.activeSession.Options.ShowOverlayThumbnailLabels )
                        this._showThumbnailLabel( thumbnailBox, thumbnailBox._workset.WorksetName )
                    else
                        this._removeThumbnailLabel( thumbnailBox )

                    // Thumbnail background. GNOME does not show wallpapers in the thumbnails, so the actor is our own.
                    // Do not show wallpapers in the overview when wallpaper management is disabled (#70)
                    const background = wallpaperManagementDisabled ? null : this._backgroundForWorkspace( i )
                    if ( background ) {
                        const monitor = Main.layoutManager.monitors[thumbnailBox.monitorIndex] ?? Main.layoutManager.primaryMonitor
                        // The thumbnail contents use stage coordinates, and the window clones must be above the wallpaper
                        this.backgrounds.showInOwnActor( thumbnailBox, thumbnailBox._contents, background, {
                            monitorIndex : monitor.index,
                            x            : monitor.x,
                            y            : monitor.y,
                            atBottom     : true,
                        } )
                    } else {
                        this.backgrounds.removeOwnActor( thumbnailBox )
                    }

                    this._trackThumbnailWindows( thumbnailBox )
                    this.updateOverlay( overviewState, thumbnailBox._workset, i )
                } )

                // Overview workspace previews. These actors belong to GNOME, so the GNOME wallpaper is recorded to put back later.
                for ( const gsWorkspace of this.gsWorkspaces.keys() ) {
                    const bgManager = gsWorkspace._background?._bgManager
                    const workspaceIndex = gsWorkspace.metaWorkspace?.index()
                    if ( !bgManager || workspaceIndex === undefined ) continue

                    const background = wallpaperManagementDisabled ? null : this._backgroundForWorkspace( workspaceIndex )
                    if ( background )
                        this.backgrounds.override( bgManager, background )
                    else
                        this.backgrounds.restore( bgManager )
                }
            } finally {
                this._refreshingOverview = false
            }

        } catch ( e ) { dev.log( e ) }
    }

    /**
     * Shows a label below a workspace thumbnail. The thumbnail clips its children to its allocation,
     * so the clip moves to the scaled view of the workspace, and the label goes below the thumbnail.
     * @param {WorkspaceThumbnail} thumbnailBox - The thumbnail
     * @param {string} text - The label text
     */
    _showThumbnailLabel( thumbnailBox, text ) {
        if ( !thumbnailBox.worksetLabel ) {
            const label = new St.Label( { style_class: "workspace-preview-label worksets-thumbnail-label" } )
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END
            thumbnailBox.worksetLabel = label
            thumbnailBox.add_child( label )
            thumbnailBox.clip_to_allocation = false
            thumbnailBox._viewport.clip_to_allocation = true

            // Place the label below the thumbnail on each allocation
            thumbnailBox._worksetPreviousLayout = thumbnailBox.layout_manager
            thumbnailBox.layout_manager = new ThumbnailLabelLayout( label )
        }
        thumbnailBox.worksetLabel.set_text( text )
    }
    /**
     * Makes the thumbnails as big as fits in the width of the overview.
     */
    _setThumbnailScale() {
        try {
            const box = this.thumbnailsBox
            if ( !box ) return
            const monitor = Main.layoutManager.primaryMonitor
            let scale = workspaceThumbnail.MAX_THUMBNAIL_SCALE

            // The overview limits the height of the thumbnails box to maxThumbnailScale of its height, which would
            // take the room of the labels and the padding from the thumbnails. Without that limit, the box has
            // the height that it asks for, which already follows the width of the thumbnails.
            if ( !Object.prototype.hasOwnProperty.call( box, "maxThumbnailScale" ) )
                Object.defineProperty( box, "maxThumbnailScale", { get: () => 1, configurable: true } )

            // The thumbnails take the whole width of the parent, which does not depend on the scale.
            // They must not be wider: GNOME centers the thumbnails as if the box had the width that it asks for,
            // so the last ones would be outside of the box, where clicks do not reach it.
            const count = box._thumbnails?.length ?? 0
            const portholeWidth = box._porthole?.width
            const parent = box.get_parent()
            const availableWidth = parent?.has_allocation() ? parent.width : monitor?.width
            if ( count && portholeWidth && availableWidth ) {
                const themeNode = box.get_theme_node()
                const padding = themeNode.get_padding( St.Side.LEFT ) + themeNode.get_padding( St.Side.RIGHT ) +
                    themeNode.get_border_width( St.Side.LEFT ) + themeNode.get_border_width( St.Side.RIGHT )
                const spacing = themeNode.get_length( "spacing" ) * ( count - 1 )
                const fitScale = ( availableWidth - padding - spacing - THUMBNAILS_FIT_MARGIN ) / ( count * portholeWidth )
                if ( fitScale > 0 ) scale = Math.min( fitScale * ( this._thumbnailFitCorrection ?? 1 ), THUMBNAIL_MAX_SCALE )
            }

            this._fixThumbnailsOverflowOnAllocation()
            if ( box._maxThumbnailScale === scale ) return
            box._maxThumbnailScale = scale
            box.queue_relayout()
        } catch ( e ) { dev.log( e ) }
    }

    /**
     * The width that the overview gives to the thumbnails box can be less than the width of its parent,
     * for example with a dock. When the thumbnails do not fit, GNOME moves them to the right, past the box.
     * After an allocation like that, the scale becomes the one of the thumbnails, which fit the box, and
     * the correction is kept for the next times. The scale only goes down, so this does not repeat.
     */
    _fixThumbnailsOverflowOnAllocation() {
        const box = this.thumbnailsBox
        if ( !box || this._overflowCheckedBox === box ) return
        this._stopFixingThumbnailsOverflow()
        this._overflowCheckedBox = box
        this._thumbnailsAllocationId = box.connect( "notify::allocation", () => {
            if ( this._thumbnailsOverflowLater ) return
            this._thumbnailsOverflowLater = global.compositor.get_laters().add( Meta.LaterType.BEFORE_REDRAW, () => {
                this._thumbnailsOverflowLater = 0
                this._fixThumbnailsOverflow( box )
                return GLib.SOURCE_REMOVE
            } )
        } )
        // The overview makes a new box at times: forget this one when it goes
        box.connect( "destroy", () => {
            if ( this._overflowCheckedBox !== box ) return
            this._thumbnailsAllocationId = 0
            this._stopFixingThumbnailsOverflow()
            if ( this.thumbnailsBox === box ) this.thumbnailsBox = null
        } )
    }
    _fixThumbnailsOverflow( box ) {
        try {
            const thumbnails = box._thumbnails ?? []
            const portholeWidth = box._porthole?.width
            if ( !box.has_allocation() || !thumbnails.length || !portholeWidth ) return
            const [width, height] = box.get_size()
            const contentBox = box.get_theme_node().get_content_box( new Clutter.ActorBox( { x1: 0, y1: 0, x2: width, y2: height } ) )
            const x1 = Math.min( ...thumbnails.map( thumbnail => thumbnail.x ) )
            const x2 = Math.max( ...thumbnails.map( thumbnail => thumbnail.x + thumbnail.width ) )
            if ( x1 >= contentBox.x1 - THUMBNAILS_FIT_MARGIN && x2 <= contentBox.x2 + THUMBNAILS_FIT_MARGIN ) return

            // The thumbnails have the scale that fits the box, but GNOME asked for a bigger one
            const fittedScale = thumbnails[0].width / portholeWidth
            if ( !( fittedScale > 0 ) || fittedScale >= box._maxThumbnailScale ) return
            dev.log( "Thumbnails overflow the box, scale", box._maxThumbnailScale, "->", fittedScale )
            this._thumbnailFitCorrection = ( this._thumbnailFitCorrection ?? 1 ) * fittedScale / box._maxThumbnailScale
            box._maxThumbnailScale = fittedScale
            box.queue_relayout()
        } catch ( e ) { dev.log( e ) }
    }
    _stopFixingThumbnailsOverflow() {
        const box = this._overflowCheckedBox
        if ( this._thumbnailsOverflowLater ) {
            global.compositor.get_laters().remove( this._thumbnailsOverflowLater )
            this._thumbnailsOverflowLater = 0
        }
        // The overview may have destroyed the box already
        if ( box && this._thumbnailsAllocationId ) {
            try { box.disconnect( this._thumbnailsAllocationId ) } catch ( e ) { /* already destroyed */ }
        }
        this._thumbnailsAllocationId = 0
        this._overflowCheckedBox = null
    }

    /**
     * Follows the windows of the workspace of a thumbnail, for its window count badge and its opacity.
     * @param {WorkspaceThumbnail} thumbnailBox - The thumbnail
     */
    _trackThumbnailWindows( thumbnailBox ) {
        const metaWorkspace = thumbnailBox.metaWorkspace
        if ( !metaWorkspace ) return
        if ( !thumbnailBox._worksetWindowSignals ) {
            const update = () => this._updateThumbnailWindows( thumbnailBox )
            thumbnailBox._worksetWindowSignals = [
                metaWorkspace.connect( "window-added", update ),
                metaWorkspace.connect( "window-removed", update ),
            ]
            thumbnailBox._worksetDestroyId = thumbnailBox.connect( "destroy", () => this._untrackThumbnailWindows( thumbnailBox, true ) )
        }
        this._updateThumbnailWindows( thumbnailBox )
    }
    /**
     * Shows the number of windows of the workspace in a badge at the top left corner of the thumbnail,
     * and makes the thumbnail translucent when there are none.
     * @param {WorkspaceThumbnail} thumbnailBox - The thumbnail
     */
    _updateThumbnailWindows( thumbnailBox ) {
        try {
            const count = thumbnailBox.metaWorkspace.list_windows()
                .filter( w => !w.is_skip_taskbar() && !w.is_on_all_workspaces() ).length
            thumbnailBox._viewport.opacity = count ? 255 : EMPTY_THUMBNAIL_OPACITY

            if ( !thumbnailBox._worksetBadge ) {
                const label = new St.Label( { x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER } )
                thumbnailBox._worksetBadge = new St.Bin( { style_class: "worksets-thumbnail-badge", child: label } )
                thumbnailBox._worksetBadge.set_position( THUMBNAIL_BADGE_MARGIN, THUMBNAIL_BADGE_MARGIN )
                thumbnailBox.add_child( thumbnailBox._worksetBadge )
            }
            thumbnailBox._worksetBadge.child.text = String( count )
            thumbnailBox._worksetBadge.visible = count > 0
        } catch ( e ) { dev.log( e ) }
    }
    _untrackThumbnailWindows( thumbnailBox, destroyed = false ) {
        for ( const id of thumbnailBox._worksetWindowSignals ?? [] )
            thumbnailBox.metaWorkspace?.disconnect( id )
        thumbnailBox._worksetWindowSignals = null
        if ( destroyed ) return
        if ( thumbnailBox._worksetDestroyId ) thumbnailBox.disconnect( thumbnailBox._worksetDestroyId )
        thumbnailBox._worksetDestroyId = 0
        if ( thumbnailBox._viewport ) thumbnailBox._viewport.opacity = 255
        thumbnailBox._worksetBadge?.destroy()
        thumbnailBox._worksetBadge = null
    }

    _removeThumbnailLabel( thumbnailBox ) {
        if ( !thumbnailBox.worksetLabel ) return
        thumbnailBox.layout_manager = thumbnailBox._worksetPreviousLayout ?? new Clutter.FixedLayout()
        thumbnailBox._worksetPreviousLayout = null
        thumbnailBox.worksetLabel.destroy()
        thumbnailBox.worksetLabel = null
        thumbnailBox.clip_to_allocation = true
        if ( thumbnailBox._viewport ) thumbnailBox._viewport.clip_to_allocation = false
    }

    _removeOverlay( view ) {
        view._worksetOverlayBox?.destroy()
        view._worksetOverlayBox = null
    }

    updateOverlay( overviewState, workset, i ) {
        try {
            const view = this.wsvWorkspaces[i]
            if ( !view ) return

            // Delete old overlay box and rebuild
            this._removeOverlay( view )

            // Stop after background change if overlay box is not enabled
            if ( !Me.session.activeSession.Options.ShowWorkspaceOverlay )
                return

            // Global box
            view._worksetOverlayBox = new St.BoxLayout( {
                style_class : "workspace-overlay",
                x_align     : Clutter.ActorAlign.FILL, x_expand    : true,
                y_align     : Clutter.ActorAlign.FILL, y_expand    : true,
            } )
            view.add_child( view._worksetOverlayBox )

            // Label text
            let worksetLabel = new St.Label( {
                style_class : "workset-label",
                x_align     : Clutter.ActorAlign.START, x_expand    : true,
                y_align     : Clutter.ActorAlign.START, y_expand    : true,
            } )
            worksetLabel.set_text( workset?.WorksetName || "" )
            view._worksetOverlayBox.add_child( worksetLabel )

            if ( overviewState >= overviewControls.ControlsState.APP_GRID )
                return

            // Icon buttons
            let iconsBox = new St.BoxLayout( {
                x_align  : Clutter.ActorAlign.END, x_expand : true,
                y_align  : Clutter.ActorAlign.START, y_expand : false,
            } )
            view._worksetOverlayBox.add_child( iconsBox )

            let iconOptions = {
                style_class: "overlay-icon", icon_size: 24
            }

            // Button to access panel menu, if it is disabled
            if ( !Me.session.activeSession.Options.ShowPanelIndicator )
                uiUtils.createIconButton( iconsBox, "emblem-system-symbolic", () => {
                    Me.session.activeSession.Options.ShowPanelIndicator ? Me.worksetsIndicator.toggleMenu() : null
                    Me.session.activeSession.Options.ShowPanelIndicator = true
                    Me.session.applySession()
                }, iconOptions, { msg: "Customised Workspaces options menu" } )

            // Action buttons for custom workspaces
            if ( workset ) {
                uiUtils.createIconButton( iconsBox, "document-edit-symbolic", () => {
                    Me.session.editWorkset( workset )
                }, iconOptions, { msg: "Edit '" + workset.WorksetName + "'" } )
                uiUtils.createIconButton( iconsBox, "image-x-generic-symbolic", () => {
                    Me.session.setWorksetBackgroundImage( workset, Me.session.isDarkMode )
                }, iconOptions, { msg: "Change the background for '" + workset.WorksetName + "'" } )
                uiUtils.createIconButton( iconsBox, "window-close-symbolic", () => {
                    Me.session.closeWorkset( workset ); Me.workspaceViewManager.refreshThumbnailBoxes()
                }, iconOptions, { msg: "Disengage '" + workset.WorksetName + "'" } )
            }

            // Image for empty workspace thumbnail
            if ( !workset /* && Me.workspaceManager.NumGlobalWorkspaces == i+1 */ ) {
                uiUtils.createIconButton( iconsBox, "document-new-symbolic", () => {
                    Me.workspaceManager.switchToWorkspace( i ); Me.session.newWorkset( null, true, true )
                }, iconOptions, { msg: "Create new custom workspace here" } )

                let btn = uiUtils.createIconButton( iconsBox, "go-jump-symbolic", () => {
                    try {
                        if ( btn.menu ) return btn.menu.bye()

                        btn.menu = new popupMenu.PopupMenu( btn, Clutter.ActorAlign.START, St.Side.TOP )
                        this.menus.push( btn.menu )
                        btn.menu.bye = function () {
                            Main.uiGroup.remove_child( btn.menu.actor )
                            btn.menu.actor.hide()
                            btn.menu.destroy()
                            btn.menu = null
                            return true
                        }

                        let menuItems = []
                        let defaultMenuItem
                        Me.session.Worksets.forEach( function ( workset, ii ) {
                            // Don't show active worksets
                            let activeIndex = Me.session.getWorksetActiveIndex( workset )
                            if ( activeIndex > -1 ) return

                            let menuItem = new popupMenu.PopupMenuItem( "" )
                            menuItems.push( menuItem )
                            if ( workset.WorksetName == Me.session.DefaultWorkset.WorksetName ) defaultMenuItem = menuItem
                            menuItem._workset = workset
                            menuItem.label.set_text( menuItem._workset.WorksetName )

                            menuItem.buttonPressId = menuItem.connect( compat.menuItemClickSignal, () => {
                                Me.workspaceManager.loadDefaults = false
                                Me.workspaceManager.noUpdate = true
                                Me.workspaceManager.switchToWorkspace( i )
                                Me.session.displayWorkset( workset )
                                // Something is switching to the last workspace after this menu is destroyed
                                // This is my hack to make sure we stay on the right one
                                this.signals.add( GLib.timeout_add( null, 230, () => {
                                    Me.workspaceManager.switchToWorkspace( i )
                                    Me.workspaceManager.loadDefaults = true
                                    Me.workspaceManager.noUpdate = false
                                    Me.workspaceManager._workspaceUpdate()
                                    return false
                                } ) )
                                btn.menu.bye()
                            } )

                            if ( Me.session.activeSession.Default == menuItem._workset.WorksetName )
                                btn.menu.defaultItem = menuItem._workset.WorksetName

                            menuItem.setOrnament( popupMenu.Ornament.NONE )
                            btn.menu.addMenuItem( menuItem, 0 )
                        }, this )

                        // Move the active workset to the top
                        if ( !utils.isEmpty( defaultMenuItem ) ) {
                            btn.menu.moveMenuItem( defaultMenuItem, 0 )
                            defaultMenuItem.setOrnament( popupMenu.Ornament.DOT )
                        }

                        // If no inactive worksets for the menu, add an option to create
                        if ( menuItems.length == 0 ) {
                            let menuItem = new popupMenu.PopupMenuItem( "" )
                            menuItems.push( menuItem )
                            menuItem.label.set_text( "Create New Workspace Here" )
                            menuItem.buttonPressId = menuItem.connect( "button-press-event", () => {
                                Me.workspaceManager.switchToWorkspace( i ); Me.session.newWorkset( null, true, true )
                                btn.menu.bye()
                            } )
                            menuItem.setOrnament( popupMenu.Ornament.NONE )
                            btn.menu.addMenuItem( menuItem, 0 )
                        }

                        Main.uiGroup.add_child( btn.menu.actor )
                        this.signals.add( GLib.timeout_add( null, 5000, () => { if ( !utils.isEmpty( btn.menu ) ) btn.menu.bye(); return false } ) )
                        btn.menu.open()
                    } catch ( e ) { dev.log( e ) }
                }, iconOptions, { msg: "Choose a custom workspace to load here" } )
                btn.connect( "destroy", () => { if ( btn.menu ) btn.menu.bye() } )
            }

        } catch ( e ) { dev.log( e ) }
    }
}