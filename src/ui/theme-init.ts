/**
 * Классический скрипт в <head> страниц интерфейса (собирается в dist/theme-init.js
 * как IIFE, без import). Выполняется до отрисовки: применяет тему, размер текста,
 * контраст, движение и палитру по зеркалу настроек в localStorage и прячет текст до
 * перевода интерфейса (класс i18n-pending снимает приложение; страховка — таймер,
 * чтобы страница не осталась пустой при сбое).
 */
import { applyAppearance, readPrefsMirror } from './theme';

const root = document.documentElement;
applyAppearance(readPrefsMirror());
root.classList.add('i18n-pending');
setTimeout(() => root.classList.remove('i18n-pending'), 1000);
