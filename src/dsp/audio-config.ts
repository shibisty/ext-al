/** Как часто анализатор отправляет измерения, мс. Он же шаг блоков громкости. */
export const METER_INTERVAL_MS = 100;

/** Уровень, возвращаемый для полной тишины, dBFS / LUFS. */
export const SILENCE_DB = -100;

/** Окно «громкости программы» (с гейтингом), секунды. Для Night — до 30. */
export const PROGRAM_WINDOW_S = 20;

/** Окно накопления для LRA, секунды. */
export const LRA_WINDOW_S = 300;
