/**
 * Точка входа worklet-модуля: регистрирует все процессоры за один addModule().
 * Собирается в dist/audio-processors.js.
 */
import './analyzer-processor';
import './compressor-processor';
import './limiter-processor';
