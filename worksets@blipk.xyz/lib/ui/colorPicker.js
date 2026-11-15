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
 * A grid of 256 colors that writes the chosen color into an St.Entry as "#rrggbb".
 */

// External imports
import St from "gi://St"
import Clutter from "gi://Clutter"

// Internal imports
import * as compat from "../../compat.js"

const GRID_SIZE = 16
const LIGHTEST = 88 // Lightness (%) of the first hue row
const DARKEST = 18 // Lightness (%) of the last hue row
const SATURATION = 75 // %
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

/**
 * Converts an HSL color to "#rrggbb".
 * @param {number} hue - 0 to 360
 * @param {number} saturation - 0 to 100
 * @param {number} lightness - 0 to 100
 * @returns {string} The color
 */
const hslToHex = ( hue, saturation, lightness ) => {
    const s = saturation / 100
    const l = lightness / 100
    const a = s * Math.min( l, 1 - l )
    const channel = ( n ) => {
        const k = ( n + hue / 30 ) % 12
        const value = l - a * Math.max( -1, Math.min( k - 3, 9 - k, 1 ) )
        return Math.round( value * 255 ).toString( 16 ).padStart( 2, "0" )
    }
    return `#${channel( 0 )}${channel( 8 )}${channel( 4 )}`
}

/**
 * The 256 colors, by row: a gray scale from white to black,
 * then 15 rows of 16 hues from light to dark.
 */
export const PICKER_COLORS = ( () => {
    const rows = [Array.from( { length: GRID_SIZE }, ( _, column ) => hslToHex( 0, 0, 100 - column * 100 / ( GRID_SIZE - 1 ) ) )]
    for ( let row = 0; row < GRID_SIZE - 1; row++ ) {
        const lightness = LIGHTEST - row * ( LIGHTEST - DARKEST ) / ( GRID_SIZE - 2 )
        rows.push( Array.from( { length: GRID_SIZE }, ( _, column ) => hslToHex( column * 360 / GRID_SIZE, SATURATION, lightness ) ) )
    }
    return rows
} )()

/**
 * Makes the color grid for an entry. A click on a color writes it into the entry,
 * and the entry text shows in its color. The button below the grid clears the entry.
 * @param {St.Entry} entry - The entry with the color
 * @param {string} clearLabel - Label of the button that clears the color
 * @returns {St.BoxLayout} The color picker
 */
export const createColorPicker = ( entry, clearLabel = "Default color" ) => {
    const picker = new St.BoxLayout( { ...compat.verticalBox(), style_class: "worksets-color-picker", x_align: Clutter.ActorAlign.CENTER } )
    const swatches = []

    for ( const colors of PICKER_COLORS ) {
        const row = new St.BoxLayout( { style_class: "worksets-color-picker-row" } )
        for ( const color of colors ) {
            const swatch = new St.Button( {
                style_class     : "worksets-color-swatch",
                style           : `background-color: ${color};`,
                can_focus       : true,
                accessible_name : color,
            } )
            swatch.color = color
            swatch.connect( "clicked", () => entry.set_text( color ) )
            row.add_child( swatch )
            swatches.push( swatch )
        }
        picker.add_child( row )
    }

    const clearButton = new St.Button( { style_class: "button worksets-color-clear", label: clearLabel, x_align: Clutter.ActorAlign.START } )
    clearButton.connect( "clicked", () => entry.set_text( "" ) )
    picker.add_child( clearButton )

    // Show the color in the entry text, and mark its swatch
    const update = () => {
        const text = entry.get_text().trim().toLowerCase()
        const valid = COLOR_PATTERN.test( text )
        entry.style = valid ? `color: ${text};` : null
        for ( const swatch of swatches ) {
            if ( valid && swatch.color === text ) swatch.add_style_pseudo_class( "checked" )
            else swatch.remove_style_pseudo_class( "checked" )
        }
    }
    entry.clutter_text.connect( "text-changed", update )
    update()

    return picker
}
