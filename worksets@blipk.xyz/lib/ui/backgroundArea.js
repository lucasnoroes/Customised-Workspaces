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

/*
 * Choice of the area of a background image that the desktop shows.
 *
 * GNOME Shell can only zoom a background around its center. To show another area, the extension
 * saves that area of the image to a new file and uses the new file as the background, with the
 * ZOOM style. An area is { x, y, width }: the left and top of the area and its width, as fractions
 * of the image width and height. Its height comes from the aspect ratio of the monitor.
 */

// External imports
import St from "gi://St"
import Cogl from "gi://Cogl"
import GLib from "gi://GLib"
import Clutter from "gi://Clutter"
import GdkPixbuf from "gi://GdkPixbuf"

import * as Main from "resource:///org/gnome/shell/ui/main.js"
import * as ModalDialog from "resource:///org/gnome/shell/ui/modalDialog.js"

// Internal imports
import * as dev from "../../dev.js"
import * as compat from "../../compat.js"

const PREVIEW_MAX_WIDTH = 720
const PREVIEW_MAX_HEIGHT = 440
const MIN_AREA_FRACTION = 0.1 // Smallest area, as a fraction of the largest area
const SCROLL_ZOOM_STEP = 1.1
const JPEG_QUALITY = "95"

/** @returns {number} Width / height of the primary monitor */
export const monitorAspect = () => {
    const monitor = Main.layoutManager.primaryMonitor
    return monitor && monitor.height > 0 ? monitor.width / monitor.height : 16 / 9
}

/**
 * Makes the largest rectangle with an aspect ratio inside a rectangle.
 * @param {number} width - Width of the outer rectangle
 * @param {number} height - Height of the outer rectangle
 * @param {number} aspect - Width / height of the inner rectangle
 * @returns {{width: number, height: number}} Size of the inner rectangle
 */
const largestArea = ( width, height, aspect ) => width / height > aspect
    ? { width: height * aspect, height }
    : { width, height: width / aspect }

/**
 * Loads an image file with its embedded orientation applied, as the GNOME background does.
 * @param {string} path - The image file
 * @param {number} maxWidth - Scale the image down to this width, or -1 for the full size
 * @param {number} maxHeight - Scale the image down to this height, or -1 for the full size
 * @returns {GdkPixbuf.Pixbuf} The image
 */
const loadImage = ( path, maxWidth = -1, maxHeight = -1 ) => {
    let pixbuf = GdkPixbuf.Pixbuf.new_from_file( path ).apply_embedded_orientation()
    if ( maxWidth > 0 && maxHeight > 0 ) {
        const scale = Math.min( 1, maxWidth / pixbuf.width, maxHeight / pixbuf.height )
        pixbuf = pixbuf.scale_simple(
            Math.max( 1, Math.round( pixbuf.width * scale ) ),
            Math.max( 1, Math.round( pixbuf.height * scale ) ),
            GdkPixbuf.InterpType.BILINEAR
        )
    }
    return pixbuf
}

/**
 * Saves an area of an image to a new file.
 * @param {string} sourcePath - The image file
 * @param {{x: number, y: number, width: number}} area - The area
 * @param {number} aspect - Width / height of the area
 * @param {string} destDir - The directory for the new file
 * @returns {string} Path of the new file
 */
export const saveArea = ( sourcePath, area, aspect, destDir ) => {
    const pixbuf = loadImage( sourcePath )
    const width = Math.max( 1, Math.min( pixbuf.width, Math.round( area.width * pixbuf.width ) ) )
    const height = Math.max( 1, Math.min( pixbuf.height, Math.round( width / aspect ) ) )
    const x = Math.max( 0, Math.min( pixbuf.width - width, Math.round( area.x * pixbuf.width ) ) )
    const y = Math.max( 0, Math.min( pixbuf.height - height, Math.round( area.y * pixbuf.height ) ) )
    const areaPixbuf = pixbuf.new_subpixbuf( x, y, width, height )

    GLib.mkdir_with_parents( destDir, 0o755 )
    const [type, extension] = pixbuf.get_has_alpha() ? ["png", "png"] : ["jpeg", "jpg"]
    const destPath = GLib.build_filenamev( [destDir, `area-${GLib.uuid_string_random()}.${extension}`] )
    if ( type === "jpeg" ) areaPixbuf.savev( destPath, type, ["quality"], [JPEG_QUALITY] )
    else areaPixbuf.savev( destPath, type, [], [] )
    return destPath
}

/**
 * Opens a dialog that shows the image with a rectangle for the area. Drag the rectangle to move it,
 * click to center it on a point, and scroll to make it smaller or larger.
 * @param {string} sourcePath - The image file
 * @param {number} aspect - Width / height of the area
 * @param {{x: number, y: number, width: number}|null} area - The current area, or null for the largest area at the center
 * @param {string} title - The dialog title
 * @param {Function} callback - Gets the chosen area when the user clicks "Done"
 */
export const chooseArea = ( sourcePath, aspect, area, title, callback ) => {
    let pixbuf
    try {
        pixbuf = loadImage( sourcePath, PREVIEW_MAX_WIDTH, PREVIEW_MAX_HEIGHT )
    } catch ( e ) {
        dev.log( e )
        return false
    }
    const previewWidth = pixbuf.width
    const previewHeight = pixbuf.height
    const largest = largestArea( previewWidth, previewHeight, aspect )

    const dialog = new ModalDialog.ModalDialog( { styleClass: "worksets-area-dialog" } )
    dialog.contentLayout.add_child( new St.Label( { text: title, style_class: "worksets-area-title" } ) )
    dialog.contentLayout.add_child( new St.Label( {
        text        : "Drag the rectangle, click to center it, scroll to zoom",
        style_class : "worksets-area-hint",
    } ) )

    // The image, with dimmed areas around the rectangle
    const image = new St.ImageContent( { preferred_width: previewWidth, preferred_height: previewHeight } )
    compat.setImageData(
        image, pixbuf.get_pixels(),
        pixbuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
        previewWidth, previewHeight, pixbuf.get_rowstride()
    )
    const preview = new St.Widget( {
        content  : image,
        width    : previewWidth,
        height   : previewHeight,
        reactive : true,
        x_align  : Clutter.ActorAlign.CENTER,
    } )
    const dims = [0, 1, 2, 3].map( () => new St.Widget( { style_class: "worksets-area-dim" } ) )
    const frame = new St.Widget( { style_class: "worksets-area-frame" } )
    dims.forEach( dim => preview.add_child( dim ) )
    preview.add_child( frame )
    dialog.contentLayout.add_child( preview )

    // The rectangle, in preview pixels
    const rect = area
        ? { x: area.x * previewWidth, y: area.y * previewHeight, width: area.width * previewWidth }
        : { x: ( previewWidth - largest.width ) / 2, y: ( previewHeight - largest.height ) / 2, width: largest.width }

    const layout = () => {
        rect.width = Math.max( largest.width * MIN_AREA_FRACTION, Math.min( largest.width, rect.width ) )
        const height = rect.width / aspect
        rect.x = Math.max( 0, Math.min( previewWidth - rect.width, rect.x ) )
        rect.y = Math.max( 0, Math.min( previewHeight - height, rect.y ) )

        frame.set_position( rect.x, rect.y )
        frame.set_size( rect.width, height )
        // Above, below, left and right of the rectangle
        dims[0].set_position( 0, 0 )
        dims[0].set_size( previewWidth, rect.y )
        dims[1].set_position( 0, rect.y + height )
        dims[1].set_size( previewWidth, previewHeight - rect.y - height )
        dims[2].set_position( 0, rect.y )
        dims[2].set_size( rect.x, height )
        dims[3].set_position( rect.x + rect.width, rect.y )
        dims[3].set_size( previewWidth - rect.x - rect.width, height )
    }
    layout()

    const pointerPosition = ( event ) => {
        const [stageX, stageY] = event.get_coords()
        const [, x, y] = preview.transform_stage_point( stageX, stageY )
        return [x, y]
    }

    // Drag
    let drag = null
    preview.connect( "button-press-event", ( actor, event ) => {
        if ( event.get_button() !== Clutter.BUTTON_PRIMARY ) return Clutter.EVENT_PROPAGATE
        const [x, y] = pointerPosition( event )
        const height = rect.width / aspect
        const inside = x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + height
        if ( !inside ) {
            rect.x = x - rect.width / 2
            rect.y = y - height / 2
            layout()
        }
        drag = { offsetX: x - rect.x, offsetY: y - rect.y, grab: global.stage.grab( preview ) }
        return Clutter.EVENT_STOP
    } )
    preview.connect( "motion-event", ( actor, event ) => {
        if ( !drag ) return Clutter.EVENT_PROPAGATE
        const [x, y] = pointerPosition( event )
        rect.x = x - drag.offsetX
        rect.y = y - drag.offsetY
        layout()
        return Clutter.EVENT_STOP
    } )
    const endDrag = () => {
        drag?.grab.dismiss()
        drag = null
    }
    preview.connect( "button-release-event", () => {
        if ( !drag ) return Clutter.EVENT_PROPAGATE
        endDrag()
        return Clutter.EVENT_STOP
    } )
    preview.connect( "destroy", endDrag )

    // Zoom around the center of the rectangle
    preview.connect( "scroll-event", ( actor, event ) => {
        let factor
        switch ( event.get_scroll_direction() ) {
        case Clutter.ScrollDirection.UP: factor = 1 / SCROLL_ZOOM_STEP; break
        case Clutter.ScrollDirection.DOWN: factor = SCROLL_ZOOM_STEP; break
        case Clutter.ScrollDirection.SMOOTH: {
            const [, dy] = event.get_scroll_delta()
            if ( dy === 0 ) return Clutter.EVENT_STOP
            factor = Math.pow( SCROLL_ZOOM_STEP, dy )
            break
        }
        default: return Clutter.EVENT_PROPAGATE
        }
        const centerX = rect.x + rect.width / 2
        const centerY = rect.y + rect.width / aspect / 2
        rect.width *= factor
        rect.width = Math.max( largest.width * MIN_AREA_FRACTION, Math.min( largest.width, rect.width ) )
        rect.x = centerX - rect.width / 2
        rect.y = centerY - rect.width / aspect / 2
        layout()
        return Clutter.EVENT_STOP
    } )

    dialog.setButtons( [
        { label: "Cancel", key: Clutter.KEY_Escape, action: () => dialog.close() },
        {
            label  : "Whole image",
            action : () => {
                rect.width = largest.width
                rect.x = ( previewWidth - largest.width ) / 2
                rect.y = ( previewHeight - largest.height ) / 2
                layout()
            },
        },
        {
            label   : "Done",
            default : true,
            action  : () => {
                dialog.close()
                callback( { x: rect.x / previewWidth, y: rect.y / previewHeight, width: rect.width / previewWidth } )
            },
        },
    ] )
    dialog.open()
    return true
}
