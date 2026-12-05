#!/usr/bin/env -S gjs -m

/*
 * Customised Workspaces extension for Gnome 3
 * This file is part of the Customised Workspaces extension for Gnome 3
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

"use strict"

// External imports
import Gio from "gi://Gio"
import GLib from "gi://GLib"
import Gdk from "gi://Gdk?version=3.0"
import Gtk from "gi://Gtk?version=3.0"
import Pango from "gi://Pango"

// Find the root datadir of the extension using import.meta.url
export function getDatadir() {
    const thisFile = Gio.File.new_for_uri( import.meta.url )
    // appChooser.js is at lib/ui/appChooser.js, so go up 3 levels to get the extension root, then up 1 more for the repo root
    return thisFile.get_parent().get_parent().get_parent().get_parent().get_path()
}

// Old method kept for verification - uses error stack trace for path discovery
export function getDatadirFromErrorStack() {
    const m = /@(.+):\d+/.exec( ( new Error() ).stack.split( "\n" )[1] )
    const p = m[1].split( ":" )[1]
    return Gio.File.new_for_path( p ).get_parent().get_parent().get_parent().get_parent().get_path()
}

window.worksets = {
    dir: GLib.build_filenamev( [
        getDatadir(),
        "worksets@blipk.xyz"
    ] )
}
const worksets = window.worksets
imports.searchPath.unshift( worksets.dir )

worksets.metadata = ( () => {
    let data = GLib.file_get_contents( worksets.dir + "/metadata.json" )[1]
    return JSON.parse( new TextDecoder().decode( data ) )
} )()
worksets.resource_path = worksets.metadata["resource-path"]
worksets.application_id = worksets.metadata["application-id"]
worksets.is_local = worksets.dir.startsWith( GLib.get_user_data_dir() )
window._ = imports.gettext.domain( worksets.metadata["gettext-domain"] ).gettext

export class worksetsAppChooser {
    constructor( ARGV ) {
        this.application = new Gtk.Application( {
            application_id : worksets.application_id,
            flags          : Gio.ApplicationFlags.FLAGS_NONE
        } )
        //GLib.set_prgname('worksets');
        //GLib.set_application_name('worksets');

        this.WorksetName = ""
        // With --remove: the applications to choose from, to remove one of them from the favourites
        this.removeChoices = null

        // Extension
        const GioSSS = Gio.SettingsSchemaSource
        let schemaDir = GLib.build_pathv( "/", [worksets.dir, "schemas"] )
        let schemaSource = GioSSS.new_from_directory( schemaDir, GioSSS.get_default(), false )
        let schemaObj = schemaSource.lookup( worksets.metadata["settings-schema"], true )
        this.settings = new Gio.Settings( { settings_schema: schemaObj } )

        this._initOptions()
        this.application.connect( "activate", this.vfunc_activate.bind( this ) )
        this.application.connect( "startup", this.vfunc_startup.bind( this ) )
        this.application.connect( "handle-local-options", this.vfunc_handle_local_options.bind( this ) )
    }

    vfunc_startup() {
        this._buildUI()
    }

    _buildUI() {
        this.dialog = new Gtk.Dialog( {
            title           : "Select an application",
            use_header_bar  : 1,
            default_width   : 520,
            default_height  : 560,
            icon_name       : "xapp-prefs-toolbar-symbolic",
            application     : this.application
        } )
        this.dialog.add_button( "Cancel", Gtk.ResponseType.CANCEL )
        this.dialog.add_button( this.removeChoices ? "Remove" : "Select", Gtk.ResponseType.OK )
        this.dialog.set_default_response( Gtk.ResponseType.OK )
        this.dialog.set_response_sensitive( Gtk.ResponseType.OK, false )
        this.dialog.connect( "destroy", () => Gtk.main_quit() )

        const content = this.dialog.get_content_area()
        content.spacing = 8
        content.margin = 12

        const heading = new Gtk.Label( {
            label  : this.removeChoices
                ? "Will be removed from '" + this.WorksetName + "' favourites"
                : "Will be added to '" + this.WorksetName + "' favourites",
            xalign : 0,
            wrap   : true
        } )
        content.pack_start( heading, false, false, 0 )

        this.searchEntry = new Gtk.SearchEntry( {
            placeholder_text: this.removeChoices ? "Search favourite applications" : "Search applications and web apps"
        } )
        content.pack_start( this.searchEntry, false, false, 0 )

        this.listBox = new Gtk.ListBox( { selection_mode: Gtk.SelectionMode.BROWSE, activate_on_single_click: false } )
        this.listBox.set_filter_func( row => !this._query || row._searchText.includes( this._query ) )
        const choices = this.removeChoices ? this._getRemoveChoices() : this._getApplications()
        for ( const choice of choices )
            this.listBox.add( this._buildRow( choice ) )

        const scrolled = new Gtk.ScrolledWindow( { hscrollbar_policy: Gtk.PolicyType.NEVER, vexpand: true } )
        scrolled.get_style_context().add_class( "frame" )
        scrolled.add( this.listBox )
        content.pack_start( scrolled, true, true, 0 )

        this.listBox.connect( "row-selected", ( _box, row ) => {
            this.dialog.set_response_sensitive( Gtk.ResponseType.OK, row !== null )
        } )
        this.listBox.connect( "row-activated", () => this.dialog.response( Gtk.ResponseType.OK ) )

        this.searchEntry.connect( "search-changed", () => this._applySearch() )
        // Enter on the search picks the selected (by default the first) match. The entry tells about
        // the changes of the text a moment later, so the search is applied first, for the text typed until Enter.
        this.searchEntry.connect( "activate", () => {
            this._applySearch()
            if ( this.listBox.get_selected_row() ) this.dialog.response( Gtk.ResponseType.OK )
        } )
        // Arrow down goes from the search to the list
        this.searchEntry.connect( "key-press-event", ( _entry, event ) => {
            const [, keyval] = event.get_keyval()
            if ( keyval !== Gdk.KEY_Down ) return false
            const row = this.listBox.get_selected_row()
            if ( row ) row.grab_focus()
            return row !== null
        } )

        content.show_all()
        this.searchEntry.grab_focus()
    }

    /**
     * All applications that would show in the app grid, including installed web apps (PWAs),
     * sorted by name. Gtk.AppChooserDialog hid the applications that don't open files or URLs,
     * which is the case of the web apps of Chrome and other Chromium browsers.
     */
    _getApplications() {
        const seen = new Set()
        return Gio.AppInfo.get_all()
            .filter( app => {
                const id = app.get_id()
                if ( !id || seen.has( id ) || !app.should_show() ) return false
                seen.add( id )
                return true
            } )
            .map( app => {
                const name = app.get_display_name() || app.get_name() || app.get_id()
                const webApp = this._webAppInfo( app )
                const subtitle = webApp ? webApp : ( app.get_description() || "" )
                return { id: app.get_id(), app, name, subtitle }
            } )
            .sort( ( a, b ) => a.name.localeCompare( b.name ) || a.subtitle.localeCompare( b.subtitle ) )
    }

    /**
     * The favourite applications given with --remove, sorted by name, with how many environments have each one.
     * An application that is no longer installed is listed too, with the name kept in the favourites.
     */
    _getRemoveChoices() {
        const { apps, total } = this.removeChoices
        return apps
            .map( ( { name: id, displayName, environments } ) => {
                let app = null
                try {
                    app = Gio.DesktopAppInfo.new( id )
                } catch ( e ) { /* Not installed */ }
                const name = app?.get_display_name() || app?.get_name() || displayName || id
                const where = environments >= total
                    ? `In all ${total} environments`
                    : `In ${environments} of ${total} environments`
                const details = app ? this._webAppInfo( app ) : "Not installed"
                const subtitle = details ? `${where} · ${details}` : where
                return { id, app, name, subtitle }
            } )
            .sort( ( a, b ) => a.name.localeCompare( b.name ) || a.subtitle.localeCompare( b.subtitle ) )
    }

    /**
     * When the application is a web app (PWA), says so, with the browser profile that it belongs to,
     * so that the same web app installed in two profiles can be told apart.
     * @returns {string|null} e.g. "Web app · Personal", or null if it isn't a web app
     */
    _webAppInfo( app ) {
        const id = app.get_id() || ""
        const commandline = app.get_commandline() || ""

        if ( id.startsWith( "org.gnome.Epiphany.WebApp" ) ) return "Web app · Epiphany"
        if ( !commandline.includes( "--app-id=" ) ) return null

        let argv = []
        try {
            argv = GLib.shell_parse_argv( commandline )[1] || []
        } catch ( e ) {
            return "Web app"
        }
        const profileArg = argv.find( arg => arg.startsWith( "--profile-directory=" ) )
        if ( !profileArg ) return "Web app"
        const profileDir = profileArg.slice( "--profile-directory=".length )
        const profileName = this._browserProfileName( GLib.path_get_basename( argv[0] || "" ), profileDir )
        return "Web app · " + ( profileName || profileDir )
    }

    /**
     * Reads the name the user gave to a Chromium browser profile, from the browser's "Local State" file.
     * @param {string} browser - Name of the browser executable, e.g. "google-chrome"
     * @param {string} profileDir - Profile directory, e.g. "Profile 1"
     * @returns {string|null}
     */
    _browserProfileName( browser, profileDir ) {
        const configDirs = {
            "google-chrome"          : "google-chrome",
            "google-chrome-stable"   : "google-chrome",
            "google-chrome-beta"     : "google-chrome-beta",
            "google-chrome-unstable" : "google-chrome-unstable",
            "chromium"               : "chromium",
            "chromium-browser"       : "chromium",
            "brave"                  : "BraveSoftware/Brave-Browser",
            "brave-browser"          : "BraveSoftware/Brave-Browser",
            "microsoft-edge"         : "microsoft-edge",
            "microsoft-edge-stable"  : "microsoft-edge",
            "vivaldi"                : "vivaldi",
            "vivaldi-stable"         : "vivaldi"
        }
        const configDir = configDirs[browser]
        if ( !configDir ) return null

        this._profileNames = this._profileNames || {}
        if ( !( configDir in this._profileNames ) ) {
            this._profileNames[configDir] = {}
            try {
                const path = GLib.build_filenamev( [GLib.get_user_config_dir(), configDir, "Local State"] )
                const [ok, data] = GLib.file_get_contents( path )
                if ( ok ) {
                    const infoCache = JSON.parse( new TextDecoder().decode( data ) )?.profile?.info_cache || {}
                    for ( const [dir, info] of Object.entries( infoCache ) )
                        if ( info?.name ) this._profileNames[configDir][dir] = info.name
                }
            } catch ( e ) { /* No profile names, the profile directory is shown instead */ }
        }
        return this._profileNames[configDir][profileDir] || null
    }

    _buildRow( { id, app, name, subtitle } ) {
        const row = new Gtk.ListBoxRow()
        row._choice = { id, app, name }
        row._searchText = [name, subtitle, id, app?.get_executable()]
            .filter( Boolean ).join( " " ).toLowerCase()

        const box = new Gtk.Box( { orientation: Gtk.Orientation.HORIZONTAL, spacing: 12, margin: 6 } )
        const icon = app?.get_icon()
            ? Gtk.Image.new_from_gicon( app.get_icon(), Gtk.IconSize.DND )
            : Gtk.Image.new_from_icon_name( "application-x-executable", Gtk.IconSize.DND )
        icon.pixel_size = 32
        box.pack_start( icon, false, false, 0 )

        const labels = new Gtk.Box( { orientation: Gtk.Orientation.VERTICAL, valign: Gtk.Align.CENTER } )
        const nameLabel = new Gtk.Label( { label: name, xalign: 0, ellipsize: Pango.EllipsizeMode.END } )
        labels.pack_start( nameLabel, false, false, 0 )
        if ( subtitle ) {
            const subtitleLabel = new Gtk.Label( { label: subtitle, xalign: 0, ellipsize: Pango.EllipsizeMode.END } )
            subtitleLabel.get_style_context().add_class( "dim-label" )
            labels.pack_start( subtitleLabel, false, false, 0 )
        }
        box.pack_start( labels, true, true, 0 )

        row.add( box )
        return row
    }

    _applySearch() {
        const query = this.searchEntry.get_text().trim().toLowerCase()
        if ( query === this._query ) return
        this._query = query
        this.listBox.invalidate_filter()
        this._selectFirstVisibleRow()
    }

    _selectFirstVisibleRow() {
        const matches = row => !this._query || row._searchText.includes( this._query )
        const selected = this.listBox.get_selected_row()
        if ( selected && matches( selected ) ) return
        const first = this.listBox.get_children().find( matches )
        if ( first ) this.listBox.select_row( first )
        else this.listBox.unselect_all()
    }

    vfunc_activate() {
        this.dialog.show()
        this.dialog.present()
        this._selectFirstVisibleRow()
        if ( this.dialog.run() == Gtk.ResponseType.OK ) {
            const choice = this.listBox.get_selected_row()?._choice
            if ( choice ) {
                const app = choice.app
                let newFav = {
                    "name"        : choice.id,
                    "displayName" : app?.get_name() || app?.get_display_name() || choice.name || "Unkown App Name",
                    "icon"        : app?.get_icon()?.to_string() || "",
                    "exec"        : app?.get_commandline() || ""
                }
                print( JSON.stringify( newFav ) )
            }
        }
        this.dialog.close()
    }

    _initOptions() {
        this.application.add_main_option(
            "version",
            "v".charCodeAt( 0 ),
            GLib.OptionFlags.NONE,
            GLib.OptionArg.NONE,
            _( "Show release version" ),
            null
        )

        this.application.add_main_option(
            "workset",
            "w".charCodeAt( 0 ),
            GLib.OptionFlags.NONE,
            GLib.OptionArg.STRING,
            _( "Default selected app" ),
            null
        )

        this.application.add_main_option(
            "remove",
            "r".charCodeAt( 0 ),
            GLib.OptionFlags.NONE,
            GLib.OptionArg.STRING,
            _( "Choose a favourite to remove, among these: JSON {total, apps: [{name, displayName, environments}]}" ),
            null
        )
    }

    vfunc_handle_local_options( application, options ) {
        try {
            if ( options.contains( "version" ) ) {
                print( `${worksets.metadata.name} v${worksets.metadata.version}` )
                return 0
            }

            if ( options.contains( "workset" ) ) {
                this.WorksetName = options.lookup_value( "workset", null ).unpack()
            }

            if ( options.contains( "remove" ) ) {
                const parsed = JSON.parse( options.lookup_value( "remove", null ).unpack() )
                const apps = ( Array.isArray( parsed?.apps ) ? parsed.apps : [] )
                    .filter( app => typeof app?.name === "string" && app.name )
                    .map( app => ( {
                        name         : app.name,
                        displayName  : typeof app.displayName === "string" ? app.displayName : "",
                        environments : Number.isInteger( app.environments ) ? app.environments : 0
                    } ) )
                const total = Number.isInteger( parsed?.total ) ? parsed.total : 0
                this.removeChoices = { apps, total }
            }

            this.application.register( null )
            this.application.activate()
            return 0
        } catch ( e ) {
            console.error( e )
            return 1
        }
    }
}

( new worksetsAppChooser() ).application.run( [imports.system.programInvocationName].concat( ARGV ) )