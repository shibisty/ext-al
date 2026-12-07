/**
 * Classic script in the <head> of the interface pages (built into dist/theme-init.js
 * as an IIFE, without imports). Runs before the first paint: applies the theme, text size,
 * contrast, motion and palette from the settings mirror in localStorage and hides text until
 * the interface is translated (the app removes the i18n-pending class; a timer is the fallback,
 * so that the page never stays blank after a failure).
 */
import { applyAppearance, readPrefsMirror } from './theme';

const root = document.documentElement;
applyAppearance(readPrefsMirror());
root.classList.add('i18n-pending');
setTimeout(() => root.classList.remove('i18n-pending'), 1000);
