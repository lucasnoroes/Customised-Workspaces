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
import Gio from "gi://Gio"
import GLib from "gi://GLib"
import St from "gi://St"
import Shell from "gi://Shell"
import Clutter from "gi://Clutter"

import * as Main from "resource:///org/gnome/shell/ui/main.js"
import * as workspaceSwitcherPopup from "resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js"
// import * as workspace from "resource:///org/gnome/shell/ui/workspace.js"

// Internal imports
import { WorksetsInstance as Me } from "./extension.js"
import * as dev from "./dev.js"
import * as utils from "./utils.js"
import * as workspaceIsolater from "./workspaceIsolater.js"

// Keys that switch to the next workspace with windows, instead of the next workspace
const SKIPPING_KEYBINDINGS = ["switch-to-workspace-left", "switch-to-workspace-right"]

export class WorkspaceManager {
    constructor() {
        try {
            Me.workspaceManager = this
            this.signals = new utils.SignalHandler()
            this.signals.add( global.window_manager, "switch-workspace", this._activeWorkspaceChanged.bind( this ) )

            // Scrolling skips the workspaces without windows. With Shift, it goes to the next workspace, as in GNOME
            this.injectionHandler = new utils.InjectionHandler()
            this.injectionHandler.add(
                Main.wm, "handleWorkspaceScroll",
                ( originalMethod ) =>
                    function handleWorkspaceScroll( event ) {
                        if ( event.type() === Clutter.EventType.SCROLL &&
                            !( event.get_state() & Clutter.ModifierType.SHIFT_MASK ) )
                            return Me.workspaceManager._handleSkippingWorkspaceScroll( this, event, originalMethod )
                        return originalMethod.call( this, event )
                    }
            )

            // The keys that switch to the workspace on the left or right also skip the workspaces without windows
            for ( const name of SKIPPING_KEYBINDINGS )
                Main.wm.setCustomKeybindingHandler( name, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
                    this._onSkippingKeybinding.bind( this ) )

            this.loadDefaults = true
            this.noUpdate = false

            this._createWorksetLabel()

            this.activateIsolater( true )
            this._workspaceUpdate()
            this.loadDefaultWorksets()
            this._workspaceUpdate()
        } catch ( e ) { dev.log( e ) }
    }
    destroy() {
        try {
            this.switchToWorkspace( 0 )
            this._workspaceUpdate( true )
            this.injectionHandler.destroy()
            for ( const name of SKIPPING_KEYBINDINGS )
                Main.wm.setCustomKeybindingHandler( name, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
                    Main.wm._showWorkspaceSwitcher.bind( Main.wm ) )
            this.signals.destroy()
            this.worksetLabel?.destroy()
            this.worksetLabel = null
            // The scroll throttle time-out may have been removed with the signals
            Main.wm._canScroll = true
        } catch ( e ) { dev.log( e ) }
    }
    /**
     * Adds the label with the name of the environment of the active workspace,
     * next to the workspace dots of the top bar.
     */
    _createWorksetLabel() {
        try {
            this.worksetLabel = new St.Label( {
                style_class : "worksets-workspace-label",
                y_align     : Clutter.ActorAlign.CENTER,
                visible     : false,
            } )
            // After the workspace dots
            const activities = Main.panel.statusArea.activities?.container
            if ( activities?.get_parent() === Main.panel._leftBox )
                Main.panel._leftBox.insert_child_above( this.worksetLabel, activities )
            else
                Main.panel._leftBox.insert_child_at_index( this.worksetLabel, 0 )
            this.updateWorksetLabel()
        } catch ( e ) { dev.log( e ) }
    }
    /** Shows the name of the environment of the active workspace, or hides the label when it has none. */
    updateWorksetLabel() {
        try {
            if ( !this.worksetLabel ) return
            const index = Me.gWorkspaceManager.get_active_workspace_index()
            const name = Me.session.workspaceMaps["Workspace" + index]?.currentWorkset ?? ""
            const workset = Me.session.Worksets.find( w => w.WorksetName === name )
            this.worksetLabel.text = name
            this.worksetLabel.style = workset?.LabelColor ? `color: ${workset.LabelColor};` : null
            this.worksetLabel.visible = name !== ""
        } catch ( e ) { dev.log( e ) }
    }
    /**
     * Finds the next workspace with windows, going around from the last workspace to the first one.
     * @param {number} step - 1 for the next workspaces, -1 for the previous ones
     * @returns {number} The index of the workspace, or -1 if no other workspace has windows
     */
    _nextWorkspaceWithWindows( step ) {
        const count = Me.gWorkspaceManager.get_n_workspaces()
        const activeIndex = Me.gWorkspaceManager.get_active_workspace_index()
        for ( let i = 1; i < count; i++ ) {
            const index = ( ( activeIndex + step * i ) % count + count ) % count
            if ( this.getWorkspaceWindows( index )?.length ) return index
        }
        return -1
    }

    /**
     * Same as WindowManager.handleWorkspaceScroll(), but skips the workspaces without windows,
     * and goes around from the last workspace to the first one.
     * @param {object} wm - Main.wm
     * @param {Clutter.Event} event - The scroll event
     * @param {Function} originalMethod - The original WindowManager.handleWorkspaceScroll()
     * @returns {boolean} Clutter.EVENT_STOP or Clutter.EVENT_PROPAGATE
     */
    _handleSkippingWorkspaceScroll( wm, event, originalMethod ) {
        try {
            if ( !wm._canScroll ) return Clutter.EVENT_PROPAGATE

            // Step in workspace indexes: up is the previous workspace, as in handleWorkspaceScroll()
            const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL
            let step
            switch ( event.get_scroll_direction() ) {
            case Clutter.ScrollDirection.UP: step = -1; break
            case Clutter.ScrollDirection.DOWN: step = 1; break
            case Clutter.ScrollDirection.LEFT: step = rtl ? 1 : -1; break
            case Clutter.ScrollDirection.RIGHT: step = rtl ? -1 : 1; break
            default: return originalMethod.call( wm, event )
            }

            const index = this._nextWorkspaceWithWindows( step )
            if ( index >= 0 ) wm.actionMoveWorkspace( Me.gWorkspaceManager.get_workspace_by_index( index ) )

            // Same throttle as WindowManager.handleWorkspaceScroll()
            wm._canScroll = false
            this.signals.add( GLib.timeout_add( GLib.PRIORITY_DEFAULT, 150, () => {
                wm._canScroll = true
                return GLib.SOURCE_REMOVE
            } ) )
            return Clutter.EVENT_STOP
        } catch ( e ) {
            dev.log( e )
            return originalMethod.call( wm, event )
        }
    }

    /**
     * Handler of the keys that switch to the workspace on the left or right: goes to the next workspace
     * with windows, and shows the workspace switcher popup as GNOME does.
     * @param {Meta.Display} display - The display
     * @param {Meta.Window} window - The focused window
     * @param {Meta.KeyBinding} binding - The key binding
     */
    _onSkippingKeybinding( display, window, binding ) {
        try {
            if ( !Main.sessionMode.hasWorkspaces || Me.gWorkspaceManager.n_workspaces === 1 ) return
            // In a vertical layout, left and right do nothing, as in GNOME
            if ( Me.gWorkspaceManager.layout_rows === -1 ) return

            const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL
            const left = binding.get_name().endsWith( "-left" )
            const index = this._nextWorkspaceWithWindows( left !== rtl ? -1 : 1 )
            if ( index < 0 ) return
            Main.wm.actionMoveWorkspace( Me.gWorkspaceManager.get_workspace_by_index( index ) )

            if ( !Main.overview.visible ) {
                if ( !Main.wm._workspaceSwitcherPopup ) {
                    Main.wm._workspaceTracker.blockUpdates()
                    Main.wm._workspaceSwitcherPopup = new workspaceSwitcherPopup.WorkspaceSwitcherPopup()
                    Main.wm._workspaceSwitcherPopup.connect( "destroy", () => {
                        Main.wm._workspaceTracker.unblockUpdates()
                        Main.wm._workspaceSwitcherPopup = null
                        Main.wm._isWorkspacePrepended = false
                    } )
                }
                Main.wm._workspaceSwitcherPopup.display( index )
            }
        } catch ( e ) { dev.log( e ) }
    }
    _workspaceUpdate( destroyClean = false ) {
        if ( this.noUpdate ) return
        try {
            let min_workspaces = 1

            let currents = []
            utils.forEachEntry( Me.session.workspaceMaps, function ( workspaceMapKey, workspaceMapValues, i ) {
                // Remove any worksets that are set to current on more than one workspace
                if ( workspaceMapValues.currentWorkset != "" ) {
                    if ( currents.indexOf( workspaceMapValues.currentWorkset ) > -1 ) {
                        Me.session.workspaceMaps[workspaceMapKey].currentWorkset = ""
                    }

                    currents.push( workspaceMapValues.currentWorkset )
                }

                // Minimum workspaces should be one more than the workspace index that the last active workset is on
                if ( !destroyClean ) {
                    let index = parseInt( workspaceMapKey.replace( "Workspace", "" ) )
                    if ( workspaceMapValues.currentWorkset != "" && index > min_workspaces - 2 ) {
                        min_workspaces = index + 2
                    }

                }
            }, this )

            if ( min_workspaces < 2 ) min_workspaces = 2


            const currentWorkspaces = []
            const n_global_workspaces = Me.gWorkspaceManager.n_workspaces

            // Make all workspaces non-persistent
            for ( let i = n_global_workspaces - 1; i >= 0; i-- ) {
                currentWorkspaces[i] = Me.gWorkspaceManager.get_workspace_by_index( i )
                currentWorkspaces[i]._keepAliveId = false
            }


            for ( let i = 0; i < min_workspaces - 1; i++ ) {
                // If we have less than the minimum workspaces create new ones
                if ( !currentWorkspaces[i] )
                    currentWorkspaces[i] = Me.gWorkspaceManager.append_new_workspace( false, global.get_current_time() )

                // Make all workspaces persistent again
                currentWorkspaces[i]._keepAliveId = true
            }


            // Update the workspace view
            Main.wm._workspaceTracker._checkWorkspaces()
        } catch ( e ) { dev.log( e ) }
    }
    _activeWorkspaceChanged() {
        try {
            this.updateWorksetLabel()
            this._workspaceUpdate()
            let foundActive = false
            //Loop through worksets and load the one which is set to current
            Me.session.Worksets.forEach( function ( workset, worksetIndex ) {
                if ( Me.session.workspaceMaps["Workspace" + this.activeWorkspaceIndex].currentWorkset == workset.WorksetName ) {
                    foundActive = workset.WorksetName
                    Me.session.displayWorkset( Me.session.Worksets[worksetIndex] )
                }
            }, this )

            // If there's not any active on the workspace,
            // load any that are set to default here, or just display the background/favourites from the default
            if ( foundActive === false ) this.loadDefaultWorksets()

            this._workspaceUpdate()

            // Update the overlay
            if ( Me.workspaceViewManager ) Me.workspaceViewManager.refreshOverview()
        } catch ( e ) { dev.log( e ) }
    }
    loadDefaultWorksets() {
        try {
            if ( !this.loadDefaults ) return

            let found = false
            Me.session.Worksets.forEach( function ( workset, worksetIndex ) {
                let map = Me.session.workspaceMaps["Workspace" + this.activeWorkspaceIndex]
                if ( map.currentWorkset == workset.WorksetName ||
                    ( map.currentWorkset == "" && map.defaultWorkset == workset.WorksetName ) ) {
                    Me.session.displayWorkset( Me.session.Worksets[worksetIndex] )
                    Me.session.workspaceMaps["Workspace" + this.activeWorkspaceIndex].currentWorkset = workset.WorksetName
                    found = true
                }
            }, this )

            if ( !found ) Me.session.displayWorkset( Me.session.DefaultWorkset, false, true )
        } catch ( e ) { dev.log( e ) }
    }
    getWorkspaceWindows( workspaceIndex ) {
        try {
            if ( workspaceIndex === undefined || workspaceIndex === null ) workspaceIndex = Me.gWorkspaceManager.get_active_workspace_index()

            const workspace = Me.gWorkspaceManager.get_workspace_by_index( workspaceIndex )
            const windows = workspace
                .list_windows()
                .filter( function ( w ) { return !w.is_skip_taskbar() && !w.is_on_all_workspaces() } )
            return windows
        } catch ( e ) { dev.log( e ) }
    }
    get activeWorkspace() {
        this._workspaceUpdate()
        return Me.gWorkspaceManager.get_active_workspace()
    }
    get activeWorkspaceIndex() {
        this._workspaceUpdate()
        return Me.gWorkspaceManager.get_active_workspace_index()
    }
    get NumGlobalWorkspaces() {
        this._workspaceUpdate()
        return Me.gWorkspaceManager.n_workspaces
    }
    get activeWorksetName() {
        try {
            this._workspaceUpdate()
            if ( Me.session.workspaceMaps["Workspace" + this.activeWorkspaceIndex] == undefined ) {
                let obj = { ["Workspace" + this.activeWorkspaceIndex]: { "defaultWorkset": "", "currentWorkset": "" } }
                Object.assign( Me.session.workspaceMaps, obj )
                Me.session.saveSession()
            }
            return Me.session.workspaceMaps["Workspace" + this.activeWorkspaceIndex].currentWorkset
        } catch ( e ) { dev.log( e ) }
    }
    set activeWorksetName( workset ) {
        try {
            let name = workset.WorksetName || workset
            this._workspaceUpdate()
            if ( Me.session.workspaceMaps["Workspace" + this.activeWorkspaceIndex] == undefined ) {
                let obj = { ["Workspace" + this.activeWorkspaceIndex]: { "defaultWorkset": "", "currentWorkset": name } }
                Object.assign( Me.session.workspaceMaps, obj )
            } else {
                Me.session.workspaceMaps["Workspace" + this.activeWorkspaceIndex].currentWorkset = name
            }
            Me.session.saveSession()
        } catch ( e ) { dev.log( e ) }
    }
    set lastWorkspaceActiveWorksetName( workset ) {
        try {
            let name = workset.WorksetName || workset
            this._workspaceUpdate()
            if ( Me.session.workspaceMaps["Workspace" + ( this.NumGlobalWorkspaces - 1 )] == undefined ) {
                let obj = { ["Workspace" + ( this.NumGlobalWorkspaces - 1 )]: { "defaultWorkset": "", "currentWorkset": name } }
                Object.assign( Me.session.workspaceMaps, obj )
            } else {
                Me.session.workspaceMaps["Workspace" + ( this.NumGlobalWorkspaces - 1 )].currentWorkset = name
            }
            Me.session.saveSession()
        } catch ( e ) { dev.log( e ) }
    }

    _readProcEnviron( pid ) {
        try {
            let envFile = Gio.file_new_for_path( "/proc/" + pid + "/environ" )
            let [success, contents] = envFile.load_contents( null )
            if ( !success ) return ""
            // /proc/[pid]/environ uses null bytes as separators
            return new TextDecoder().decode( contents ).replace( /\0/g, "\n" ).toLowerCase()
        } catch ( e ) {
            return ""
        }
    }
    _bamfHintCache = {}
    _getBamfHint( pid ) {
        if ( this._bamfHintCache[pid] ) return this._bamfHintCache[pid]
        let env = this._readProcEnviron( pid )
        let bamfIdx = env.indexOf( "bamf_desktop_file_hint=" )
        if ( bamfIdx === -1 ) return ""
        let hintValue = env.substring( bamfIdx + 23 )
        let endIdx = hintValue.indexOf( "\n" )
        if ( endIdx > -1 ) hintValue = hintValue.substring( 0, endIdx )
        let result = GLib.path_get_basename( hintValue )
        this._bamfHintCache[pid] = result
        return result
    }
    getWorkspaceAppIds( workspaceIndex, excludeFavorites = true ) {
        try {
            if ( workspaceIndex === undefined || workspaceIndex === null ) workspaceIndex = Me.gWorkspaceManager.get_active_workspace_index()

            const windowTracker = Shell.WindowTracker.get_default()
            const windows = this.getWorkspaceWindows( workspaceIndex )
            let appIDs = []

            windows.forEach( function ( w ) {
                let id = windowTracker.get_window_app( w ).get_id()

                // Snap installed applications are launched as window backed,
                // so need to get the hint that is set for ubuntus BAMF daemon from the apps environment vars
                // Possible alternative if the BAMF method proves unreliable: Shell.AppSystem.search(w.get_wm_class_instance())
                if ( id.indexOf( "window:" ) > -1 ) {
                    let bamfId = this._getBamfHint( w.get_pid() )
                    if ( bamfId ) id = bamfId
                }

                appIDs.push( id )
            }, this )

            //remove duplicates from apps with multiple windows
            appIDs = appIDs.filter( function ( item, pos ) {
                return appIDs.indexOf( item ) === pos
            }, this )

            //remove un-apped windows
            appIDs = appIDs.filter( function ( item, pos ) {
                if ( item.match( "window:" ) ) return false
                return true
            }, this )

            if ( excludeFavorites ) {
                let favApps = global.settings.get_strv( "favorite-apps" )
                appIDs = appIDs.filter( ( item, pos ) => {
                    let ret = true
                    favApps.forEach( function ( favItem ) {
                        if ( item.match( favItem ) ) ret = false
                    }, this )
                    return ret
                }, this )
            }

            return appIDs
        } catch ( e ) { dev.log( e ) }
    }
    switchToWorkspace( index = 0 ) {
        try {
            index = parseInt( index, 10 )
            this._workspaceUpdate()
            Me.gWorkspaceManager.get_workspace_by_index( index ).activate( 0 )
            this._workspaceUpdate()
        } catch ( e ) { dev.log( e ) }

    }
    /**
     * Moves a workspace to another position, with its windows and its environment.
     * The workspace maps move with the workspaces, so each environment stays on its workspace.
     * @param {number} fromIndex - Index of the workspace to move
     * @param {number} toIndex - Index of the workspace after the move
     */
    reorderWorkspace( fromIndex, toIndex ) {
        try {
            const count = Me.gWorkspaceManager.get_n_workspaces()
            if ( fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= count || toIndex >= count ) return

            const maps = []
            for ( let i = 0; i < count; i++ )
                maps.push( Me.session.workspaceMaps["Workspace" + i] ?? { defaultWorkset: "", currentWorkset: "" } )
            const [movedMap] = maps.splice( fromIndex, 1 )
            maps.splice( toIndex, 0, movedMap )

            // The maps have the old order until the reorder completes
            this.noUpdate = true
            try {
                Me.gWorkspaceManager.reorder_workspace( Me.gWorkspaceManager.get_workspace_by_index( fromIndex ), toIndex )
            } finally {
                this.noUpdate = false
            }

            maps.forEach( ( map, i ) => { Me.session.workspaceMaps["Workspace" + i] = map } )
            Me.session.saveSession()
            this._workspaceUpdate()
        } catch ( e ) { dev.log( e ) }
    }
    _moveWindowsToWorkspace() {
        //TO DO
    }
    activateIsolater( init = false ) {
        try {
            if ( !init )
                Me.session.activeSession.Options.IsolateWorkspaces = !Me.session.activeSession.Options.IsolateWorkspaces

            if ( Me.session.activeSession.Options.IsolateWorkspaces ) {
                // Defer to isolaters in other extensions
                const hasDash2Panel = Boolean( Me.gExtensions.dash2panel() ) && Boolean( Me.gExtensions.dash2panelSettings() )
                const enabledDash2Panel = hasDash2Panel && Me.gExtensions.dash2panelActive()

                const hasDash2Dock = Boolean( Me.gExtensions.dash2dock() ) && Boolean( Me.gExtensions.dash2dockSettings() )
                const enabledDash2Dock = hasDash2Dock && Me.gExtensions.dash2dockActive()

                // dev.log(
                //     `hasDash2Panel ${hasDash2Panel}`,
                //     `enabledDash2Panel ${enabledDash2Panel}`,
                //     `hasDash2Dock ${hasDash2Dock}`,
                //     `enabledDash2Dock ${enabledDash2Dock}`
                // )

                if ( ( hasDash2Panel || hasDash2Dock ) && Me.workspaceIsolater ) {
                    Me.workspaceIsolater.destroy()
                    delete Me.workspaceIsolater
                }

                if ( hasDash2Panel )
                    Me.gExtensions.dash2panelSettings().set_boolean( "isolate-workspaces", true )

                if ( hasDash2Dock )
                    Me.gExtensions.dash2dockSettings().set_boolean( "isolate-workspaces", true )

                if ( !enabledDash2Panel && !enabledDash2Dock ) {
                    Me.workspaceIsolater = new workspaceIsolater.WorkspaceIsolator()
                    workspaceIsolater.WorkspaceIsolator.refresh()
                }
            } else {
                if ( Me.gExtensions.dash2panelSettings() )
                    Me.gExtensions.dash2panelSettings().set_boolean( "isolate-workspaces", false )

                if ( Me.gExtensions.dash2dockSettings() )
                    Me.gExtensions.dash2dockSettings().set_boolean( "isolate-workspaces", false )

                if ( Me.workspaceIsolater ) {
                    Me.workspaceIsolater.destroy()
                    delete Me.workspaceIsolater
                }
            }
        } catch ( e ) { dev.log( e ) }

        Me.session.applySession()
    }

    spawnOnSwitch( workset ) {
        const cmd = Me.session.activeSession.Options.CliSwitch.replaceAll( "$CWORKSPACE", GLib.shell_quote( workset.WorksetName ) )
        const args = [
            "/usr/bin/env",
            "bash",
            "-c",
            cmd
        ]
        utils.spawnWithCallback(
            null, args, GLib.get_environ(), 0, null,
            ( stdout ) => {
                try {
                    if ( !stdout ) return
                    dev.log( "Workspace switched command output:", stdout )
                } catch ( e ) { dev.log( e ) }
            }
        )
    }
}