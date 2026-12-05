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

//External imports
import St from "gi://St"
import GLib from "gi://GLib"
import GObject from "gi://GObject"
import Clutter from "gi://Clutter"

import { gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js"

import * as Main from "resource:///org/gnome/shell/ui/main.js"
import * as util from "resource:///org/gnome/shell/misc/util.js"
import * as popupMenu from "resource:///org/gnome/shell/ui/popupMenu.js"
import * as panelMenu from "resource:///org/gnome/shell/ui/panelMenu.js"

//Internal imports
import { WorksetsInstance as Me } from "./extension.js"
import * as dev from "./dev.js"
import * as compat from "./compat.js"
import * as utils from "./utils.js"
import * as uiUtils from "./lib/ui/uiUtils.js"
import * as dialogs from "./lib/ui/dialogs.js"
import * as fileUtils from "./fileUtils.js"
import * as inputValidator from "./inputValidator.js"

// Name that the app chooser shows in "Will be added to '...' favourites"
const ALL_ENVIRONMENTS_LABEL = "All Environments"

export var WorksetsIndicator = GObject.registerClass( {
    GTypeName: "WorksetsIndicator"
}, class WorksetsIndicator extends panelMenu.Button {
    _init() {
        try {
            super._init( 0.0, "WorksetsIndicator" )
            Me.worksetsIndicator = this

            this.signals = new utils.SignalHandler()

            // Set up menu box to build into
            let hbox = new St.BoxLayout( { style_class: "panel-status-menu-box worksets-indicator-hbox" } )
            this.icon = new St.Icon( { icon_name: "preferences-desktop-workspaces", style_class: "system-status-icon worksets-indicator-icon" } )
            if ( Me.session.activeSession.Options.GrayscaleIcon )
                this.icon.add_effect_with_name(
                    "grayscale",
                    new Clutter.DesaturateEffect( { factor: 1.0 } )
                )
            hbox.add_child( this.icon );
            //let buttonText = new St.Label(    {text: (''), y_align: Clutter.ActorAlign.CENTER }   );
            //hbox.add_child(buttonText);
            ( this.add_child ) ? this.add_child( hbox ) : this.actor.add_child( hbox )

            //Build our menu
            this._buildMenu()
            this._refreshMenu()

            this.popUpMenus = []
            this.menu.connect( "menu-closed", () => {
                try {
                    Me.worksetsIndicator.popUpMenus.forEach( pm => {
                        pm.menuItem.isShowing = false
                        pm.destroy()
                    } )
                    Me.worksetsIndicator.popUpMenus = []
                    Me.worksetsIndicator._updateDetailsPanel()
                    Me.worksetsIndicator.optionsMenuItem.show()
                } catch ( e ) { dev.log( e ) }
            } )

            this.menu.connect( "open-state-changed", () => {
                try {
                    this._refreshMenu()
                } catch ( e ) { dev.log( e ) }
            } )

            // Before the workspace dots, see WorkspaceManager._createWorksetLabel() for the environment label after them
            const activities = Main.panel.statusArea.activities?.container
            if ( activities?.get_parent() === Main.panel._leftBox )
                Main.panel.addToStatusArea( "WorksetsIndicator", this, Main.panel._leftBox.get_children().indexOf( activities ), "left" )
            else
                Main.panel.addToStatusArea( "WorksetsIndicator", this, 1 )
        } catch ( e ) { dev.log( e ) }
    }
    destroy() {
        try {
            this.signals.disconnectAll()
            delete this.signals
            super.destroy()
        } catch ( e ) { dev.log( e ) }
    }
    //main UI builder
    _buildOptionsMenuItems() {
        // Sub menu for option switches
        utils.forEachEntry(
            Me.session.activeSession.Options,
            function ( optionName, optionValue ) {

                // Internal value, and the last position that "Add app to all environments" used
                if ( optionName === "AppchooserSha256" || optionName === "AllEnvironmentsAppPosition" )
                    return

                const settingsKeyName = utils.textToKebabCase( optionName )
                const summary = Me.settings.settings_schema.get_key( settingsKeyName ).get_summary()
                const description = Me.settings.settings_schema.get_key( settingsKeyName ).get_description()
                const isBoolOption = typeof Me.session.activeSession.Options[optionName] === "boolean"
                const optionMenuItem = isBoolOption
                    ? new popupMenu.PopupSwitchMenuItem( _( summary ), Me.session.activeSession.Options[optionName], { reactive: true } )
                    : new popupMenu.PopupSubMenuMenuItem( _( summary ), false )
                optionMenuItem.optionName = optionName
                const toggleOpt = ( apply = true ) => {
                // dev.log( `toggle ${optionName} ${this.reopeningMenu}` )
                    if ( this.reopeningMenu ) return
                    Me.session.activeSession.Options[optionName] = !Me.session.activeSession.Options[optionName]
                    if ( !apply ) return
                    Me.session.applySession()
                }
                let apply
                switch ( optionName ) {
                case "IsolateWorkspaces":
                    apply = () => {
                        Me.workspaceManager.activateIsolater()
                    }
                    break
                case "ReverseMenu":
                    apply = () => { toggleOpt(); Me.session.resetIndicator() }
                    break
                case "ShowWorkspaceOverly":
                    apply = () => { toggleOpt(); Me.workspaceViewManager.refreshOverview() }
                    break
                case "CliSwitch":
                    apply = () => {
                        const dialogMsg = "Please enter a valid terminal command.\nUse $CWORKSPACE var for the workspace name\nSet empty to not run anything"
                        this._promptForText( dialogMsg, Me.session.activeSession.Options["CliSwitch"], ( returnText ) => {
                            Me.session.activeSession.Options["CliSwitch"] = returnText
                            Me.session.applySession()
                            uiUtils.showUserNotification( "CLI command saved." )
                        } )
                    }
                    break
                default: apply = toggleOpt
                }
                const eventName = isBoolOption ? "toggled" : compat.menuItemClickSignal
                optionMenuItem.pressHandler = optionMenuItem.connect(
                    eventName,
                    () => {
                        if ( this._syncingOptions ) return
                        apply()
                    }
                )
                if ( isBoolOption )
                    optionMenuItem.activate = () => {
                        if ( optionMenuItem._switch.mapped ) optionMenuItem.toggle()
                    }

                uiUtils.createTooltip( optionMenuItem, { msg: description, delay: 1400 } )
                this.optionsMenuItems.push( optionMenuItem )
                this.optionsMenuItem.menu.addMenuItem( optionMenuItem )
            }, this
        )

        // This is an action, not a setting: add an application to the favourites of every environment (#69)
        const addToAllMenuItem = new popupMenu.PopupImageMenuItem( _( "Add app to all environments" ), "list-add-symbolic" )
        addToAllMenuItem.connect( "activate", () => this._addApplicationToAllEnvironments() )
        uiUtils.createTooltip( addToAllMenuItem, {
            msg   : "Choose an application and its position, to add it to the favourites of all environments",
            delay : 1400
        } )
        this.optionsMenuItems.push( addToAllMenuItem )
        this.optionsMenuItem.menu.addMenuItem( addToAllMenuItem )

        // And the opposite: remove an application from the favourites of every environment
        const removeFromAllMenuItem = new popupMenu.PopupImageMenuItem( _( "Remove app from all environments" ), "list-remove-symbolic" )
        removeFromAllMenuItem.connect( "activate", () => this._removeApplicationFromAllEnvironments() )
        uiUtils.createTooltip( removeFromAllMenuItem, {
            msg   : "Choose one of the favourite applications, to remove it from the favourites of all environments",
            delay : 1400
        } )
        this.optionsMenuItems.push( removeFromAllMenuItem )
        this.optionsMenuItem.menu.addMenuItem( removeFromAllMenuItem )
    }

    /**
     * Adds an application to the favourites of all environments (#69), in one flow:
     * the user chooses the application, and then its position.
     */
    _addApplicationToAllEnvironments() {
        this._chooseApplication( ALL_ENVIRONMENTS_LABEL, ( favApp ) => this._promptForFavoritePosition( favApp ) )
    }

    /**
     * Removes an application from the favourites of all environments. The chooser lists only
     * the applications that are in the favourites of at least one environment.
     */
    _removeApplicationFromAllEnvironments() {
        const worksets = Me.session.Worksets || []
        const favourites = new Map()
        worksets.forEach( ( workset ) => {
            ( workset.FavApps || [] ).forEach( ( fav ) => {
                if ( !fav?.name ) return
                const entry = favourites.get( fav.name ) || { name: fav.name, displayName: fav.displayName || "", environments: 0 }
                entry.environments++
                favourites.set( fav.name, entry )
            } )
        } )
        if ( !favourites.size ) {
            uiUtils.showUserNotification( "No environment has favourite applications." )
            return
        }
        const choices = JSON.stringify( { total: worksets.length, apps: [...favourites.values()] } )
        this._chooseApplication(
            ALL_ENVIRONMENTS_LABEL, ( favApp ) => Me.session.removeFavoriteFromAllWorksets( favApp ), ["-r", choices]
        )
    }

    /**
     * Asks for the position of an application in the favourites of all environments, and then adds it.
     * The dialog shows the last position that was used, thus Enter keeps it. Cancel adds nothing.
     * @param {{name: string, displayName: string, icon: string, exec: string}} favApp - The validated application
     * @param {string} [defaultText] - Text for the entry. The last position that was used, if not given.
     */
    _promptForFavoritePosition( favApp, defaultText = String( Me.session.activeSession.Options.AllEnvironmentsAppPosition ) ) {
        // The dialog cuts long lines, so keep each line short
        const dialogMsg = `Position for '${favApp.displayName || favApp.name}'\n`
            + "in the favourites of all environments.\n"
            + "1 is the first, 2 is the second.\n"
            + "-1 is the last, -2 is the second last."
        this._promptForText( dialogMsg, defaultText, ( returnText ) => {
            const position = inputValidator.InputValidator.validateFavoritePosition( returnText )
            if ( position === null ) {
                uiUtils.showUserNotification( "The position must be a whole number, for example 1 or -1." )
                this._promptForFavoritePosition( favApp, returnText )
                return
            }
            Me.session.addFavoriteToAllWorksets( favApp, position )
        }, { selectAll: true } )
    }

    /**
     * Shows a dialog that asks the user for a line of text.
     * @param {string} message - The text above the text entry
     * @param {string} defaultText - The text in the entry when the dialog opens
     * @param {function(string): void} onText - Called with the trimmed text when the user selects Done and the text is not empty
     * @param {object} [options] - Options
     * @param {boolean} [options.selectAll=false] - Select the default text, so that typed text replaces it
     */
    _promptForText( message, defaultText, onText, { selectAll = false } = {} ) {
        const buttonStyles = [
            {
                label  : "Cancel",
                key    : Clutter.KEY_Escape,
                action : function () { this.close( " " ) }
            },
            { label: "Done", default: true }
        ]
        const dialog = new dialogs.ObjectInterfaceDialog(
            message,
            ( returnText ) => {
                const text = returnText?.trim()
                if ( text ) onText( text )
            },
            true, false, [], [], buttonStyles, defaultText
        )
        if ( selectAll ) dialog.stEntryUText?.clutter_text.set_selection( 0, -1 )
    }

    /**
     * Opens the application chooser and gives the chosen application to a callback.
     * @param {string} targetName - Name that the chooser shows in "Will be added to '...' favourites"
     * @param {function({name: string, displayName: string, icon: string, exec: string}): void} onChosen - Called with the validated application
     * @param {string[]} [extraArgs] - More arguments for the chooser, e.g. ["-r", choices] to choose a favourite to remove
     */
    _chooseApplication( targetName, onChosen, extraArgs = [] ) {
        utils.spawnWithCallback(
            null,
            [fileUtils.APP_CHOOSER_EXEC(), "-w", targetName, ...extraArgs],
            GLib.get_environ(),
            0,
            null,
            ( resource ) => {
                try {
                    if ( !resource ) return
                    // S14: Validate FavApp from untrusted subprocess output
                    const favApp = inputValidator.InputValidator.validateFavApp( JSON.parse( resource ) )
                    if ( favApp === null ) return
                    onChosen( favApp )
                } catch ( e ) { dev.log( e ) }
            }
        )
    }
    _buildMenu() {
        try {
            this.optionsMenuItem = new popupMenu.PopupSubMenuMenuItem( "Extension Options", true )
            this.optionsMenuItem.icon.icon_name = "org.gnome.tweaks"
            this.optionsMenuItems = []
            this._buildOptionsMenuItems()
            this.optionsMenuItem.connect( compat.menuItemClickSignal, () => {
                this.optionsMenuItems.forEach( m => m.destroy() )
                this.optionsMenuItems = []
                this._buildOptionsMenuItems()
            } )


            // Menu sections for workset items
            this.viewSection = new popupMenu.PopupMenuSection()
            // Add separator
            this.ViewSectionSeperator = new popupMenu.PopupSeparatorMenuItem()

            // Default
            this.defaultSection = new popupMenu.PopupMenuSection()

            // Favorites
            this.favoritesSection = new popupMenu.PopupMenuSection()
            this.scrollViewFavoritesMenuSection = new popupMenu.PopupMenuSection()
            let favoritesScrollView = new St.ScrollView( {
                style_class: "ci-history-menu-section", overlay_scrollbars: true
            } )
            favoritesScrollView.add_child( this.favoritesSection.actor )
            this.scrollViewFavoritesMenuSection.actor.add_child( favoritesScrollView )


            // History
            this.historySection = new popupMenu.PopupMenuSection()
            this.scrollViewHistoryMenuSection = new popupMenu.PopupMenuSection()
            let historyScrollView = new St.ScrollView( {
                style_class: "ci-history-menu-section", overlay_scrollbars: true
            } )
            historyScrollView.add_child( this.historySection.actor )
            this.scrollViewHistoryMenuSection.actor.add_child( historyScrollView )

            // Management menu button menu
            let sessionMenuItem = new popupMenu.PopupImageMenuItem( "New Environment", "document-new-symbolic" )
            sessionMenuItem.label.set_x_expand( true )
            this.menu.sessionMenuItem = sessionMenuItem
            sessionMenuItem.connect( "activate", () => {
                Me.session.newWorkset()
                this._refreshMenu()
            } )

            uiUtils.createIconButton(
                sessionMenuItem,
                "document-save-symbolic",
                () => {
                    Me.session.loadObject()
                    this._refreshMenu()
                },
                {}, { msg: "Load a custom workspace from backups" }
            )
            // uiUtils.createIconButton(
            //     sessionMenuItem, 'document-new-symbolic',
            //     () => {Me.session.newWorkset(); this._refreshMenu();},
            //     {}, {msg: "Create new custom workspace"}
            // );

            // Orient menu
            const reverseMenu = Me.gExtensions.dash2panelActive()
                ? true : Me.session.activeSession.Options.ReverseMenu
            if ( reverseMenu ) {
                this.menu.addMenuItem( this.viewSection )
                this.menu.addMenuItem( this.optionsMenuItem )
                this.menu.addMenuItem( this.ViewSectionSeperator )

                this.menu.addMenuItem( this.defaultSection )
                this.menu.addMenuItem( this.scrollViewFavoritesMenuSection )
                this.menu.addMenuItem( this.scrollViewHistoryMenuSection )
                this.menu.addMenuItem( new popupMenu.PopupSeparatorMenuItem() )

                this.menu.addMenuItem( new popupMenu.PopupSeparatorMenuItem() )
                this.menu.addMenuItem( sessionMenuItem )
            } else {
                this.menu.addMenuItem( sessionMenuItem )
                this.menu.addMenuItem( new popupMenu.PopupSeparatorMenuItem() )

                this.menu.addMenuItem( this.defaultSection )
                this.menu.addMenuItem( this.scrollViewFavoritesMenuSection )
                this.menu.addMenuItem( this.scrollViewHistoryMenuSection )
                this.menu.addMenuItem( new popupMenu.PopupSeparatorMenuItem() )

                this.menu.addMenuItem( this.ViewSectionSeperator )
                this.menu.addMenuItem( this.optionsMenuItem )
                this.menu.addMenuItem( this.viewSection )
            }

            this._buildDetailsPanel()
        } catch ( e ) { dev.log( e ) }
    }
    /**
     * Puts the details of a workset in a panel at the side of the menu, instead of below the menu items.
     * The menu content and the panel are two columns in the box pointer of the menu.
     */
    _buildDetailsPanel() {
        this.detailsPanel = new St.BoxLayout( {
            ...compat.verticalBox(),
            style_class : "popup-menu-content worksets-details-panel",
            y_align     : Clutter.ActorAlign.START,
            visible     : false,
        } )
        const columns = new St.BoxLayout( { style_class: "worksets-menu-columns" } )
        const bin = this.menu._boxPointer.bin
        bin.set_child( null )
        columns.add_child( this.menu.box )
        columns.add_child( this.detailsPanel )
        bin.set_child( columns )

        // The section stays a section of the menu, only its actor moves to the panel
        this.menu.box.remove_child( this.viewSection.actor )
        this.detailsPanel.add_child( this.viewSection.actor )
    }
    /** Shows the details panel only while it has the details of a workset. */
    _updateDetailsPanel() {
        try {
            if ( !this.detailsPanel ) return
            const visible = this.viewSection._getMenuItems().length > 0
            if ( visible && !this.detailsPanel.visible ) {
                // Open the panel on the side of the menu that has more space on the monitor
                const monitor = Main.layoutManager.findMonitorForActor( this )
                const [x] = this.get_transformed_position()
                const [width] = this.get_transformed_size()
                const atEnd = !monitor || x + width / 2 < monitor.x + monitor.width / 2
                const columns = this.detailsPanel.get_parent()
                if ( atEnd ) columns.set_child_above_sibling( this.detailsPanel, this.menu.box )
                else columns.set_child_below_sibling( this.detailsPanel, this.menu.box )
                this.detailsPanel.remove_style_class_name( atEnd ? "worksets-details-panel-start" : "worksets-details-panel-end" )
                this.detailsPanel.add_style_class_name( atEnd ? "worksets-details-panel-end" : "worksets-details-panel-start" )
            }
            this.detailsPanel.visible = visible
        } catch ( e ) { dev.log( e ) }
    }
    //This is run periodically via _refreshMenu()
    _addWorksetMenuItemEntry( workSetsArrayBuffer, worksetIndex ) {
        try {
            let menuItem = new popupMenu.PopupSubMenuMenuItem( "", true )
            menuItem.buttonPressId = menuItem.connect( compat.menuItemClickSignal, () => {
                this._worksetSubMenuRefresh( menuItem )
                return Clutter.EVENT_STOP
            } )

            // Connect menu items to worksets array
            menuItem.workset = workSetsArrayBuffer
            menuItem.worksetIndex = worksetIndex
            menuItem.label.text = menuItem.workset.WorksetName

            // The default, edit and engage buttons are in the details panel, see _addWorksetDetailsButtons()
            let activeIndex = Me.session.getWorksetActiveIndex( menuItem.workset )

            //Decorate with indicator if active
            menuItem.favAppsMenuItems = []

            //if (activeIndex > -1) {
            let ornamentIcon = new St.BoxLayout( {} )
            menuItem.replace_child( menuItem._ornamentIcon, ornamentIcon )
            ornamentIcon.add_child( this._createDragHandle( menuItem, activeIndex > -1 ) )

            // Engaged worksets follow the workspace order (same as the workspace dots),
            // the rest come after in their stored order. _refreshMenu() adds them sorted.
            if ( activeIndex > -1 )
                this.favoritesSection.addMenuItem( menuItem )
            else
                this.historySection.addMenuItem( menuItem )
        } catch ( e ) { dev.log( e ) }
    }
    /**
     * Makes the handle that drags an engaged workset to another position, to move its workspace.
     * Worksets that are not engaged get an empty handle, so that all the names stay aligned.
     * @param {PopupSubMenuMenuItem} menuItem - The menu item of the workset
     * @param {boolean} draggable - True when the workset is engaged on a workspace
     * @returns {St.Icon} The handle
     */
    _createDragHandle( menuItem, draggable ) {
        const handle = new St.Icon( {
            icon_name   : "list-drag-handle-symbolic",
            style_class : "worksets-drag-handle",
            reactive    : draggable,
            track_hover : draggable,
            opacity     : draggable ? 255 : 0,
            y_align     : Clutter.ActorAlign.CENTER,
        } )
        if ( !draggable ) return handle

        uiUtils.createTooltip( handle, { msg: "Drag to move the workspace of '" + menuItem.workset.WorksetName + "'" } )
        handle.connect( "button-press-event", ( actor, event ) => {
            if ( event.get_button() !== Clutter.BUTTON_PRIMARY ) return Clutter.EVENT_PROPAGATE
            this._startWorksetDrag( menuItem, handle )
            return Clutter.EVENT_STOP
        } )
        handle.connect( "motion-event", ( actor, event ) => {
            if ( !this._worksetDrag ) return Clutter.EVENT_PROPAGATE
            this._moveWorksetDrag( event.get_coords()[1] )
            return Clutter.EVENT_STOP
        } )
        handle.connect( "button-release-event", () => {
            if ( !this._worksetDrag ) return Clutter.EVENT_PROPAGATE
            this._endWorksetDrag( false )
            return Clutter.EVENT_STOP
        } )
        handle.connect( "key-press-event", ( actor, event ) => {
            if ( !this._worksetDrag || event.get_key_symbol() !== Clutter.KEY_Escape ) return Clutter.EVENT_PROPAGATE
            this._endWorksetDrag( true )
            return Clutter.EVENT_STOP
        } )
        handle.connect( "destroy", () => {
            if ( this._worksetDrag?.handle === handle ) this._endWorksetDrag( true )
        } )
        return handle
    }
    _startWorksetDrag( menuItem, handle ) {
        try {
            if ( this._worksetDrag ) this._endWorksetDrag( true )
            this._worksetDrag = {
                menuItem,
                handle,
                startOrder : this.favoritesSection._getMenuItems(),
                grab       : global.stage.grab( handle ),
            }
            menuItem.add_style_pseudo_class( "checked" )
            menuItem.opacity = 180
        } catch ( e ) { dev.log( e ) }
    }
    /**
     * Moves the dragged menu item to the position under the pointer.
     * @param {number} pointerY - Pointer position on the stage
     */
    _moveWorksetDrag( pointerY ) {
        try {
            const { menuItem } = this._worksetDrag
            const others = this.favoritesSection._getMenuItems().filter( item => item !== menuItem )
            const position = others.filter( item => {
                const [, y] = item.get_transformed_position()
                const [, height] = item.get_transformed_size()
                return y + height / 2 < pointerY
            } ).length
            if ( this.favoritesSection._getMenuItems().indexOf( menuItem ) !== position )
                this.favoritesSection.moveMenuItem( menuItem, position )
        } catch ( e ) { dev.log( e ) }
    }
    /**
     * Ends the drag, and moves the workspace of the dragged workset to its new position.
     * @param {boolean} cancel - True to put the menu item back without moving the workspace
     */
    _endWorksetDrag( cancel ) {
        const drag = this._worksetDrag
        if ( !drag ) return
        this._worksetDrag = null
        try {
            drag.grab.dismiss()
            const { menuItem, startOrder } = drag
            if ( !menuItem.get_parent() ) return
            menuItem.remove_style_pseudo_class( "checked" )
            menuItem.opacity = 255

            const position = this.favoritesSection._getMenuItems().indexOf( menuItem )
            if ( cancel ) {
                this.favoritesSection.moveMenuItem( menuItem, startOrder.indexOf( menuItem ) )
                return
            }
            if ( position < 0 || position === startOrder.indexOf( menuItem ) ) return

            // The menu items are in workspace order: take the workspace that had this position
            const fromIndex = Me.session.getWorksetActiveIndex( menuItem.workset )
            const toIndex = Me.session.getWorksetActiveIndex( startOrder[position].workset )
            Me.workspaceManager.reorderWorkspace( fromIndex, toIndex )
            this._refreshMenu()
            Me.workspaceViewManager.refreshOverview()
        } catch ( e ) { dev.log( e ) }
    }
    /**
     * Adds the default, edit and engage or disengage buttons of a workset to the header of its details panel.
     * @param {PopupSubMenuMenuItem} menuItem - The menu item of the workset
     */
    _addWorksetDetailsButtons( menuItem ) {
        const workset = menuItem.workset
        const header = menuItem.worksetPopupMenu
        const isDefault = Me.session.activeSession.Default == workset.WorksetName
        const isEngaged = Me.session.getWorksetActiveIndex( workset ) > -1

        uiUtils.createIconButton(
            header, isDefault ? "starred-symbolic" : ["non-starred-symbolic", "starred-symbolic"],
            () => this._applyWorksetDetailsAction( workset, () => Me.session.setDefaultWorkset( workset ) ),
            true, { msg: "Set '" + workset.WorksetName + "' as the default" }
        )
        uiUtils.createIconButton(
            header, "document-edit-symbolic",
            () => {
                this._destroyWorksetDetails()
                Me.session.editWorkset( workset )
                this._refreshMenu()
            },
            {}, { msg: "Edit '" + workset.WorksetName + "'" }
        )
        uiUtils.createIconButton(
            header, isEngaged ? "window-close-symbolic" : "window-new-symbolic",
            () => this._applyWorksetDetailsAction( workset, () => {
                isEngaged ? Me.session.closeWorkset( workset ) : Me.session.displayWorkset( workset, true )
            } ),
            {}, { msg: isEngaged ? "Disengage '" + workset.WorksetName + "'" : "Load '" + workset.WorksetName + "' in a new workspace" }
        )
    }
    /**
     * Runs an action on a workset from its details panel, then rebuilds the menu and opens the details again,
     * so that the buttons show the new state.
     * @param {object} workset - The workset
     * @param {Function} action - The action
     */
    _applyWorksetDetailsAction( workset, action ) {
        try {
            action()
            this._destroyWorksetDetails()
            this._refreshMenu()
            Me.workspaceViewManager.refreshOverview()
            const menuItem = this._worksetMenuItemsGetAll().find( item => item.workset?.WorksetName === workset.WorksetName )
            if ( menuItem ) this._worksetSubMenuRefresh( menuItem )
        } catch ( e ) { dev.log( e ) }
    }
    /** Removes the details panel content at once, without the close animation. */
    _destroyWorksetDetails() {
        this.popUpMenus.forEach( pm => {
            pm.menuItem.isShowing = false
            pm.menuItem.worksetPopupMenu = null
            pm.destroy()
        } )
        this.popUpMenus = []
        this._updateDetailsPanel()
    }
    _worksetSubMenuRefresh( menuItem ) {
        try {
            if ( !menuItem.isShowing ) menuItem.isShowing = false
            let isShowing = menuItem.isShowing

            // Destroy any previous menus
            Me.worksetsIndicator.popUpMenus.forEach( wspopupMenu => {
                if ( wspopupMenu.menuItem.worksetPopupMenu ) wspopupMenu.menuItem.worksetPopupMenu.menu.bye( true )
                wspopupMenu.menuItem.isShowing = false
                wspopupMenu.menuItem.remove_style_pseudo_class( "checked" )
                wspopupMenu.menuItem._triangle.ease( {
                    rotation_angle_z : 0,
                    duration         : 250,
                    mode             : Clutter.AnimationMode.EASE_OUT_EXPO,
                } )
            }, this )
            Me.worksetsIndicator.popUpMenus = []

            // Area for object info
            menuItem.worksetPopupMenu = new popupMenu.PopupSubMenuMenuItem( menuItem.workset.WorksetName, true )
            menuItem.worksetPopupMenu.icon.icon_name = "org.gnome.tweaks"
            menuItem.worksetPopupMenu.actor.add_style_class_name( "panel-menu" )
            menuItem.worksetPopupMenu.menuItem = menuItem
            menuItem.worksetPopupMenu.menu.bye = function ( pass = false ) {
                try {
                    Me.worksetsIndicator.popUpMenus.forEach( wspopupMenu => {
                        //Main.uiGroup.remove_child(wspopupMenu.actor);
                        wspopupMenu.menuItem.isShowing = false
                        wspopupMenu.menuItem.remove_style_pseudo_class( "checked" )
                        wspopupMenu.menuItem._triangle.ease( {
                            rotation_angle_z : 0,
                            duration         : 250,
                            mode             : Clutter.AnimationMode.EASE_OUT_EXPO,
                        } )
                        if ( pass ) menuItem.worksetPopupMenu.menu.close( compat.menuAnimation() )
                        // Wait for the close animation
                        Me.worksetsIndicator.signals.add( GLib.timeout_add( null, 100, function () {
                            wspopupMenu.destroy()
                            Me.worksetsIndicator._updateDetailsPanel()
                            return false
                        } ) )
                        wspopupMenu.menuItem.worksetPopupMenu = null
                    }, this )

                    Me.worksetsIndicator.popUpMenus = []

                    // Wait for the close animation, only if a new view area menu has not been requested
                    if ( !pass ) Me.worksetsIndicator.signals.add(
                        GLib.timeout_add(
                            null, 100, function () {
                                Me.worksetsIndicator.optionsMenuItem.show(); return false
                            }
                        )
                    )

                } catch ( e ) { dev.log( e ) }
            }
            menuItem.worksetPopupMenu.connect( compat.menuItemClickSignal, () => {
                menuItem.worksetPopupMenu.menu.bye()
                return Clutter.SOURCE_REMOVE
                //return Clutter.EVENT_STOP;
            } )
            menuItem.worksetPopupMenu.menu.connect( "menu-closed", () => {
                //menuItem.worksetPopupMenu.menu.bye();
                //return Clutter.EVENT_STOP;
            } )
            menuItem.worksetPopupMenu.menu.connect( "destroy", () => {
                //menuItem.worksetPopupMenu.menu.bye();
                //return Clutter.EVENT_STOP;
            } )
            this._addWorksetDetailsButtons( menuItem )
            uiUtils.createIconButton(
                menuItem.worksetPopupMenu, "document-save-symbolic",
                () => {
                    Me.session.saveWorkset( menuItem.workset )
                    this._refreshMenu()
                },
                {}, { msg: "Save a backup of '" + menuItem.workset.WorksetName + "'" }
            )

            if ( Me.session.Worksets.length > 1 )
                uiUtils.createIconButton(
                    menuItem.worksetPopupMenu, "user-trash-symbolic",
                    () => {
                        menuItem.worksetPopupMenu.menu.bye()
                        Me.session.deleteWorkset( menuItem.workset )
                        this._refreshMenu()
                        Me.workspaceViewManager.refreshOverview()
                    },
                    {}, { msg: "Delete '" + menuItem.workset.WorksetName + "' and save a backup" }
                )

            let viewArea = menuItem.worksetPopupMenu.menu
            this.popUpMenus.push( menuItem.worksetPopupMenu )
            viewArea.lastOpen = menuItem

            // Background info
            // The hover color of the wallpaper buttons contrasts with the theme
            menuItem.bgMenuButton = new popupMenu.PopupBaseMenuItem( {
                style_class: "bg-display " + ( Me.session.isDarkMode ? "bg-display-dark" : "bg-display-light" )
            } )
            menuItem.bgMenuButton.content_gravity = Clutter.ContentGravity.RESIZE_ASPECT
            const [img, error] = uiUtils.setImage(
                menuItem.bgMenuButton,
                Me.session.isDarkMode ? menuItem.workset.BackgroundImageDark : menuItem.workset.BackgroundImage
            )
            if ( error ) {
                Me.session.isDarkMode ? menuItem.workset.BackgroundImageDark = "" : menuItem.workset.BackgroundImage = ""
                Me.session.applySession()
            }
            viewArea.addMenuItem( menuItem.bgMenuButton )

            let backgroundStyleOptionsBox = new St.BoxLayout( {
                ...compat.verticalBox(),
                reactive    : true,
                track_hover : true,
                x_expand    : true,
                y_expand    : true,
                x_align     : Clutter.ActorAlign.END,
                y_align     : Clutter.ActorAlign.FILL
            } )

            let modeText = Me.session.isDarkMode ? "Dark Mode" : "Light Mode"
            // uiUtils.createTooltip(
            //     menuItem.bgMenuButton,
            //     {msg: "Click to choose a new background image for " + menuItem.workset.WorksetName + " ("+modeText+")"}
            // );

            let backgroundOtherOptionsBox = new St.BoxLayout( {
                ...compat.verticalBox(),
                reactive    : true,
                track_hover : true,
                x_expand    : true,
                y_expand    : true,
                x_align     : Clutter.ActorAlign.START,
                y_align     : Clutter.ActorAlign.CENTER
            } )

            let btnDarkModeIconName = Me.session.isDarkMode ? "night-light-symbolic" : "weather-clear-symbolic"
            let btnDarkMode = uiUtils.createIconButton( backgroundOtherOptionsBox, btnDarkModeIconName, () => {
                try {
                    btnDarkMode.viewingDarkMode = btnDarkMode.icon.icon_name === "night-light-symbolic" ? true : false
                    btnDarkMode.viewingDarkMode = !btnDarkMode.viewingDarkMode
                    btnDarkMode.icon.icon_name = btnDarkMode.viewingDarkMode === true ? "night-light-symbolic" : "weather-clear-symbolic"
                    const [img, error] = uiUtils.setImage(
                        menuItem.bgMenuButton, btnDarkMode.viewingDarkMode === true
                            ? menuItem.workset.BackgroundImageDark : menuItem.workset.BackgroundImage
                    )
                    if ( error ) {
                        btnDarkMode.viewingDarkMode === true ? menuItem.workset.BackgroundImageDark = "" : menuItem.workset.BackgroundImage = ""
                        Me.session.applySession()
                    }
                    modeText = btnDarkMode.viewingDarkMode ? "Dark Mode" : "Light Mode"
                    btnDarkMode.tooltip.msg = "Currently Viewing " + modeText + " background - Click to view/change alternate mode"
                    //menuItem.bgMenuButton.tooltip.msg = "Click to choose a new background image for " + menuItem.workset.WorksetName + " ("+modeText+")"
                    updateIcons()
                } catch ( e ) { dev.log( e ) }
            },
            { x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START },
            { msg: "Currently Viewing " + modeText + " background - Click to view/change alternate mode" } )
            btnDarkMode.viewingDarkMode = Me.session.isDarkMode
            btnDarkMode.disconnect( btnDarkMode.leaveEvent )

            uiUtils.createIconButton(
                backgroundOtherOptionsBox, "zoom-fit-best-symbolic",
                () => {
                    this.menu.close()
                    Me.session.chooseWorksetBackgroundArea( menuItem.workset, btnDarkMode.viewingDarkMode )
                },
                { x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER },
                { msg: "Choose the area of the background to show" }
            )

            const updateIcons = function () {
                backgroundStyleOptionsBox.iconButtons.forEach( ( iconButton ) => {
                    const backgroundStyleToCompare = btnDarkMode.viewingDarkMode ?
                        menuItem.workset.BackgroundStyleDark : menuItem.workset.BackgroundStyle
                    if ( iconButton.tooltip ) iconButton.style_class =
                        ( iconButton.tooltip.msg.includes( backgroundStyleToCompare.toUpperCase() ) ) ? "active-icon" : "worksets-icon-button"
                } )
            }

            let btnApps = uiUtils.createIconButton(
                backgroundOtherOptionsBox,
                "bookmark-new-symbolic",
                () => {
                    try {
                        Me.session.activeSession.Options.HideAppList = !Me.session.activeSession.Options.HideAppList
                        Me.session.applySession()

                        Me.session.activeSession.Options.HideAppList ? menuItem.infoMenuButton.hide() : menuItem.infoMenuButton.show()
                        menuItem.favAppsMenuItems.forEach( b => Me.session.activeSession.Options.HideAppList ? b.hide() : b.show() )
                        btnApps.tooltip.msg =
                            ( Me.session.activeSession.Options.HideAppList ? "Show" : "Hide" )
                            + " favourite apps for "
                            + menuItem.workset.WorksetName
                    } catch ( e ) { dev.log( e ) }
                },
                { x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END },
                { msg: ( Me.session.activeSession.Options.HideAppList ? "Show" : "Hide" ) + " favourite apps for " + menuItem.workset.WorksetName }
            )
            btnApps.disconnect( btnApps.leaveEvent )

            menuItem.bgMenuButton.add_child( backgroundOtherOptionsBox )

            menuItem.bgMenuButton.clickSignalId = menuItem.bgMenuButton.connect( "activate", () => {
                Me.session.setWorksetBackgroundImage( menuItem.workset, btnDarkMode.viewingDarkMode )
                this.menu.itemActivated( compat.menuAnimation() )
            } )

            let updateBackgroundStyle = ( style, menuItem ) => {
                backgroundStyleOptionsBox.iconButtons.forEach( ( iconButton ) => {
                    if ( iconButton.tooltip ) iconButton.style_class = ( iconButton.tooltip.msg.includes( style ) ) ? "active-icon" : "worksets-icon-button"
                } )

                if ( btnDarkMode.viewingDarkMode ) {
                    Me.session.Worksets[menuItem.worksetIndex].BackgroundStyleDark = style
                    menuItem.workset.BackgroundStyleDark = style
                } else {
                    Me.session.Worksets[menuItem.worksetIndex].BackgroundStyle = style
                    menuItem.workset.BackgroundStyle = style
                }

                if ( menuItem.workset.WorksetName == Me.workspaceManager.activeWorksetName
                    || ( Me.workspaceManager.activeWorksetName == "" && menuItem.workset.WorksetName == Me.session.activeSession.Default )
                    && btnDarkMode.viewingDarkMode == Me.session.isDarkMode )
                    Me.session.setBackground(
                        Me.session.isDarkMode ? menuItem.workset.BackgroundImageDark : menuItem.workset.BackgroundImage,
                        Me.session.isDarkMode ? menuItem.workset.BackgroundStyleDark : menuItem.workset.BackgroundStyle
                    )

                Me.session.applySession()
            }

            for ( const wallPaperOption of Me.session.wallPaperOptions )
                uiUtils.createIconButton(
                    backgroundStyleOptionsBox, wallPaperOption.icon,
                    () => { updateBackgroundStyle( wallPaperOption.enum, menuItem ) },
                    {}, { msg: `Set background to '${wallPaperOption.enum}' style` }
                )

            updateIcons()
            menuItem.bgMenuButton.add_child( backgroundStyleOptionsBox )

            Me.session.activeSession.Options.DisableWallpaperManagement ? menuItem.bgMenuButton.hide() : menuItem.bgMenuButton.show()

            // -- Workset info
            let infoText = "Has these favourites"
            utils.forEachEntry( Me.session.workspaceMaps, ( workspaceMapKey, workspaceMapValues, i ) => {
                if ( workspaceMapValues.defaultWorkset == menuItem.workset.WorksetName )
                    infoText += " on the " + utils.stringifyNumber( parseInt( workspaceMapKey.replace( "Workspace", "" ) ) + 1 ) + " workspace"
            }, this )
            menuItem.infoMenuButton = new popupMenu.PopupImageMenuItem( _( infoText ), "" )
            menuItem.infoMenuButton.label.set_x_expand( true )
            menuItem.infoMenuButton.setOrnament( popupMenu.Ornament.DOT )
            let addApps = () => {
                this.menu.toggle()
                this._chooseApplication( menuItem.workset.WorksetName, ( newFav ) => {
                    Me.session.Worksets
                        .filter( w => w.WorksetName == menuItem.workset.WorksetName )[0]
                        .FavApps.push( newFav )
                    Me.session.saveSession()
                    Me.session.setFavorites()
                } )
            }
            uiUtils.createIconButton(
                menuItem.infoMenuButton,
                "list-add-symbolic", addApps,
                {}, { msg: "Add an application to '" + menuItem.workset.WorksetName + "' favourites" }
            )
            menuItem.infoMenuButton.connect( compat.menuItemClickSignal, addApps )
            uiUtils.createTooltip(
                menuItem.infoMenuButton,
                { msg: "Click to select an application to add to '" + menuItem.workset.WorksetName + "' favourites" }
            )
            viewArea.addMenuItem( menuItem.infoMenuButton )

            // Favorite Apps entries
            menuItem.workset.FavApps.forEach( function ( favApp, i ) {
                let { name, displayName, exec, icon } = favApp
                icon = icon || "web-browser-sybmolic"
                menuItem.favAppsMenuItems[i] = new popupMenu.PopupImageMenuItem( _( displayName ), icon )
                menuItem.favAppsMenuItems[i].label.set_x_expand( true )
                uiUtils.createTooltip( menuItem.favAppsMenuItems[i], { msg: "Click to launch '" + displayName + "'" } )
                menuItem.favAppsMenuItems[i].connect( "activate", () => {
                    // S6: Validate exec string before launching
                    let validatedExec = inputValidator.InputValidator.validateExecString( exec, "FavApp.exec" )
                    if ( !validatedExec ) {
                        uiUtils.showUserNotification( "Cannot launch: command contains unsafe characters" )
                        return
                    }
                    let [
                        success,
                        argv
                    ] = GLib.shell_parse_argv( validatedExec.replace( "%u", " " ).replace( "%U", " " ) )
                    util.spawn( argv )
                    // To do get pid and use AppSystem to focus window - same with the bgmenu editor
                } )
                uiUtils.createIconButton( menuItem.favAppsMenuItems[i], "edit-delete-symbolic", () => {
                    try {
                        menuItem.favAppsMenuItems[i].destroy()
                        Me.session.removeFavorite( menuItem.workset, name )
                    } catch ( e ) { dev.log( e ) }
                }, {}, { msg: "Remove '" + displayName + "' from '" + menuItem.workset.WorksetName + "' favourites" } )
                viewArea.addMenuItem( menuItem.favAppsMenuItems[i] )
            }, this )

            Me.session.activeSession.Options.HideAppList ? menuItem.infoMenuButton.hide() : menuItem.infoMenuButton.show()
            menuItem.favAppsMenuItems.forEach( b => Me.session.activeSession.Options.HideAppList ? b.hide() : b.show() )

            // -- Enable all switch if nothing to show here
            if ( Me.session.activeSession.Options.HideAppList && Me.session.activeSession.Options.DisableWallpaperManagement ) {
                menuItem.revealButton = new popupMenu.PopupSwitchMenuItem( _( "Show Details" ), false, { reactive: true } )
                menuItem.revealButton.connect( compat.menuItemClickSignal, () => {
                    Me.session.activeSession.Options.HideAppList = false
                    Me.session.activeSession.Options.DisableWallpaperManagement = false
                    Me.session.applySession()
                    menuItem.bgMenuButton.show()
                    menuItem.infoMenuButton.show()
                    menuItem.favAppsMenuItems.forEach( b => b.show() )
                    menuItem.revealButton.hide()
                    //return Clutter.SOURCE_REMOVE;
                    return Clutter.EVENT_STOP
                } )
                menuItem.revealButton.label.set_x_expand( true )
                viewArea.addMenuItem( menuItem.revealButton )
                uiUtils.createTooltip( menuItem.revealButton, { msg: "Reveal background and apps options for " + menuItem.workset.WorksetName } )
            }

            //Main.uiGroup.add_child(menuItem.worksetPopupMenu.actor);
            this.viewSection.addMenuItem( menuItem.worksetPopupMenu )
            if ( isShowing ) {
                menuItem.isShowing = false
                viewArea.bye()
                menuItem._triangle.ease( {
                    rotation_angle_z : 0,
                    duration         : 250,
                    mode             : Clutter.AnimationMode.EASE_OUT_EXPO,
                } )
            } else {
                // The details open at the side, where the triangle of the menu item points
                menuItem.add_style_pseudo_class( "checked" )
                menuItem.isShowing = true
                this._updateDetailsPanel()
                viewArea.open( compat.menuAnimation() )
                menuItem.worksetPopupMenu.show()
            }
        } catch ( e ) { dev.log( e ) }
    }
    _refreshMenu() {
        try {
            // Me.session.loadSession()

            // Ensure option switches match settings
            this._syncingOptions = true
            this.optionsMenuItems.forEach( function ( menuItem, i ) {
                if ( typeof this.optionsMenuItems[i]._switch !== "undefined" )
                    this.optionsMenuItems[i]._switch.state = Me.session.activeSession.Options[this.optionsMenuItems[i].optionName]
            }, this )
            this._syncingOptions = false

            //Remove all and re-add with any changes
            if ( !utils.isEmpty( Me.session.activeSession ) ) {
                this._worksetMenuItemsRemoveAll()
                Me.session.Worksets
                    .map( ( workset, index ) => ( { workset, index, wsIndex: Me.session.getWorksetActiveIndex( workset ) } ) )
                    .sort( ( a, b ) => {
                        const aw = a.wsIndex > -1 ? a.wsIndex : Infinity
                        const bw = b.wsIndex > -1 ? b.wsIndex : Infinity
                        return aw === bw ? a.index - b.index : aw - bw
                    } )
                    .forEach( ( { workset, index } ) => this._addWorksetMenuItemEntry( workset, index ) )
            }
        } catch ( e ) { dev.log( e ) }
    }
    _findRawWorksetByMenuItem( menuItem ) {
        let tmpWorkset = Me.session.Worksets.filter( item => item === menuItem.workset )[0]
        return tmpWorkset
    }
    _worksetMenuItemsGetAll() {
        return this.historySection._getMenuItems().concat( this.favoritesSection._getMenuItems() ).concat( this.defaultSection._getMenuItems() )
    }
    _worksetMenuItemsRemoveAll() {
        this._worksetMenuItemsGetAll().forEach( function ( mItem ) { if ( mItem.destroyIconButtons ) mItem.destroyIconButtons(); mItem.destroy() } )
    }
    _worksetMenuItemMoveToTop( menuItem ) {
        try {
            let index = Me.session.Worksets.findIndex( w => w === menuItem.workset )
            if ( index == -1 ) return
            this._addWorksetMenuItemEntry( Me.session.Worksets[index], index )
            this._refreshMenu()
        } catch ( e ) { dev.log( e ) }
    }
    toggleMenu() {
        this.reopeningMenu = true
        this.menu.toggle()
        this.reopeningMenu = false
    }
} )