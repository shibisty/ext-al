/** Сырое измерение из worklet за одно окно (100 мс). */
export interface RawMeterReading {
  /** Среднеквадратичный уровень, dBFS (мощность усреднена по каналам). */
  rmsDb: number;
  /** Сэмпловый пик за окно, dBFS. */
  peakDb: number;
  /** Оценка true peak (4× oversampling) за окно, dBTP. */
  truePeakDb: number;
  /** Мощность после K-weighting: Σ по каналам (вес × среднеквадрат). Линейная. */
  kPower: number;
}

/** Громкость по ITU-R BS.1770 / EBU R128. Значения в LUFS (LU для LRA). */
export interface LoudnessReading {
  /** Окно 400 мс. */
  momentaryLufs: number;
  /** Окно 3 с. */
  shortTermLufs: number;
  /** Громкость программы: скользящее окно с гейтингом (по режиму 10–30 с). */
  programLufs: number;
  /** Диапазон громкости (EBU Tech 3342); null, пока данных недостаточно. */
  lraLu: number | null;
}

/** Полное измерение в одной точке графа. */
export interface MeterReading {
  rmsDb: number;
  peakDb: number;
  truePeakDb: number;
  loudness: LoudnessReading;
}

// ---------- режимы и настройки ----------

export type ModeId = 'normal' | 'night' | 'maximum';

/** Настройки пользователя. Громкость на выходе не регулируется: только цель. */
export interface Settings {
  mode: ModeId;
  /** Целевая громкость программы, LUFS (калибровка под обычную системную громкость). */
  targetLufs: number;
  /** Временно отключить обработку (для сравнения на слух). */
  bypass: boolean;
  /**
   * Подгонять громкость при bypass: звук без компрессора, но с тем же уровнем программы,
   * что и в обработанном варианте (честный A/B). false — звук «как есть», усиление 0 дБ.
   */
  bypassMatch: boolean;
}

// ---------- Program Leveler ----------

export type LevelerState = 'tracking' | 'fast-lock' | 'frozen' | 'guard' | 'bypass' | 'bypass-matched';

export interface LevelerStatus {
  /** Применяемое усиление, дБ. */
  gainDb: number;
  state: LevelerState;
}

/** Событие смены медиа, пойманное на странице. */
export type MediaEventKind = 'new-media' | 'seek';

/** Работа компрессора и лимитера за последнее окно. Значения ≥ 0, дБ снижения. */
export interface DynamicsStatus {
  compressorGrDb: number;
  limiterGrDb: number;
}

// ---------- график и статистика ----------

export type ChartEventKind = 'new-media' | 'seek' | 'limiter' | 'guard';

/** Событие для маркеров на графике. `tick` — номер 100-мс отсчёта сессии. */
export interface ChartEvent {
  tick: number;
  kind: ChartEventKind;
}

/** Итоги по одному видео (сегмент между событиями new-media). Громкость в LUFS. */
export interface VideoStats {
  index: number;
  startTick: number;
  durationS: number;
  /** true — видео идёт сейчас. */
  live: boolean;
  /** Интегральная громкость с гейтингом по BS.1770. null — нет данных. */
  inputLufs: number | null;
  outputLufs: number | null;
  inputLra: number | null;
  outputLra: number | null;
  /** Среднее усиление на звучащих участках, дБ. */
  meanGainDb: number | null;
  /** Максимальный true peak на выходе, dBTP. */
  peakTpDb: number;
}

export interface SessionStatsSnapshot {
  videos: VideoStats[];
  /** Разброс (макс − мин) интегральной громкости между видео ≥ 10 с, LU. null — видео меньше двух. */
  inputSpreadLu: number | null;
  outputSpreadLu: number | null;
}

/** История для графика в «колоночном» виде (oldest → newest). */
export interface HistorySnapshot {
  /** Номер отсчёта, следующего за последним в массивах. */
  endTick: number;
  length: number;
  inShortLufs: Float32Array;
  outShortLufs: Float32Array;
  gainDb: Float32Array;
  targetLufs: Float32Array;
  compressorGrDb: Float32Array;
  limiterGrDb: Float32Array;
  state: Uint8Array;
}

/** Пара измерений «до / после», состояние выравнивателя и динамической обработки. */
export interface MeterSnapshot {
  input: MeterReading;
  output: MeterReading;
  leveler: LevelerStatus;
  dynamics: DynamicsStatus;
  /** Номер 100-мс отсчёта с начала сессии. */
  tick: number;
  targetLufs: number;
  /** События, возникшие с прошлого кадра (обычно пусто). */
  events: ChartEvent[];
  /** Статистика по видео: обновляется раз в секунду, в остальных кадрах null. */
  stats: SessionStatsSnapshot | null;
}
