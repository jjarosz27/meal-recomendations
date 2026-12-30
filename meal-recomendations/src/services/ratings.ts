
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'

// --------------------------------------------------
// USTAWIENIA
// --------------------------------------------------

const ratingsDirectory = resolve(
  import.meta.dir,
  '../../data/ratings',
)

const ratingsFile = resolve(
  ratingsDirectory,
  'ratings.json',
)

const summaryFile = resolve(
  ratingsDirectory,
  'ratings-summary.json',
)

const ALLOWED_TYPES = [
  'database',
  'modified',
  'generated',
] as const

const ALLOWED_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
] as const

export type RecipeOriginType =
  (typeof ALLOWED_TYPES)[number]

export type RecipeModel =
  (typeof ALLOWED_MODELS)[number]

// --------------------------------------------------
// TYPY
// --------------------------------------------------

export type RatingInput = {
  recipe: Record<string, unknown>
  origin: {
    type: RecipeOriginType
    model: RecipeModel | null
    originalRecipeId?: number | string | null
  }
  rating: number
  comment?: string
}

type RatingRecord = {
  id: string
  date: string
  recipe: Record<string, unknown>
  origin: RatingInput['origin']
  rating: number
  comment: string
}

type RatingStats = {
  count: number
  sum: number
  average: number
}

type ModelStats = {
  total: RatingStats
  'gemini-4-hydrogen': RatingStats
  'gemini-3.5-flash-lite': RatingStats
}

type RatingSummary = {
  database: RatingStats
  modified: ModelStats
  generated: ModelStats
}

// --------------------------------------------------
// POMOCNICZE
// --------------------------------------------------

function createEmptyStats(): RatingStats {
  return {
    count: 0,
    sum: 0,
    average: 0,
  }
}

function createEmptyModelStats(): ModelStats {
  return {
    total: createEmptyStats(),
    'gemini-4-hydrogen': createEmptyStats(),
    'gemini-3.5-flash-lite': createEmptyStats(),
  }
}

function createEmptySummary(): RatingSummary {
  return {
    database: createEmptyStats(),
    modified: createEmptyModelStats(),
    generated: createEmptyModelStats(),
  }
}

function ensureFilesExist() {
  if (!existsSync(ratingsDirectory)) {
    mkdirSync(ratingsDirectory, {
      recursive: true,
    })
  }

  if (!existsSync(ratingsFile)) {
    writeFileSync(
      ratingsFile,
      JSON.stringify([], null, 2),
      'utf8',
    )
  }

  if (!existsSync(summaryFile)) {
    writeFileSync(
      summaryFile,
      JSON.stringify(createEmptySummary(), null, 2),
      'utf8',
    )
  }
}

function readJson<T>(path: string): T {
  return JSON.parse(
    readFileSync(path, 'utf8'),
  ) as T
}

function writeJson(path: string, data: unknown) {
  writeFileSync(
    path,
    JSON.stringify(data, null, 2),
    'utf8',
  )
}

// --------------------------------------------------
// AKTUALIZOWANIE STATYSTYK
// --------------------------------------------------

function updateStats(
  stats: RatingStats,
  rating: number,
) {
  stats.count += 1
  stats.sum = Number((stats.sum + rating).toFixed(1))
  stats.average = Number(
    (stats.sum / stats.count).toFixed(2),
  )
}

// --------------------------------------------------
// WALIDACJA OCENY
// --------------------------------------------------

export function validateRatingInput(
  input: any,
): string | null {
  if (!input || typeof input !== 'object') {
    return 'Nieprawidłowe dane oceny'
  }

  if (
    !input.recipe ||
    typeof input.recipe !== 'object' ||
    Array.isArray(input.recipe)
  ) {
    return 'Brak prawidłowych danych przepisu'
  }

  if (
    typeof input.recipe['tytuł'] !== 'string' ||
    !input.recipe['tytuł'].trim()
  ) {
    return 'Przepis musi posiadać tytuł'
  }

  if (
    !Array.isArray(input.recipe['składniki']) ||
    !Array.isArray(input.recipe['kroki'])
  ) {
    return 'Przepis musi zawierać składniki i kroki'
  }

  if (
    !input.origin ||
    typeof input.origin !== 'object'
  ) {
    return 'Brak informacji o pochodzeniu przepisu'
  }

  if (!ALLOWED_TYPES.includes(input.origin.type)) {
    return 'Nieprawidłowy rodzaj przepisu'
  }

  if (
    typeof input.rating !== 'number' ||
    !Number.isFinite(input.rating) ||
    input.rating < 0 ||
    input.rating > 10 ||
    Math.round(input.rating * 10) !== input.rating * 10
  ) {
    return 'Ocena musi być liczbą od 0 do 10 z dokładnością do jednego miejsca po przecinku'
  }

  if (
    input.comment !== undefined &&
    typeof input.comment !== 'string'
  ) {
    return 'Komentarz musi być tekstem'
  }

  if (
    typeof input.comment === 'string' &&
    input.comment.length > 5000
  ) {
    return 'Komentarz może zawierać maksymalnie 5000 znaków'
  }

  if (input.origin.type === 'database') {
    if (input.origin.model !== null) {
      return 'Przepis z bazy danych nie powinien mieć przypisanego modelu'
    }
  } else {
    if (!ALLOWED_MODELS.includes(input.origin.model)) {
      return 'Nieprawidłowy model językowy'
    }
  }

  if (
    input.origin.originalRecipeId !== undefined &&
    input.origin.originalRecipeId !== null &&
    typeof input.origin.originalRecipeId !== 'number' &&
    typeof input.origin.originalRecipeId !== 'string'
  ) {
    return 'Nieprawidłowy identyfikator oryginalnego przepisu'
  }

  return null
}

// --------------------------------------------------
// ZAPIS OCENY
// --------------------------------------------------

export function saveRating(input: RatingInput) {
  ensureFilesExist()

  const ratings = readJson<RatingRecord[]>(ratingsFile)
  const summary = readJson<RatingSummary>(summaryFile)

  const record: RatingRecord = {
    id: crypto.randomUUID(),
    date: new Date().toISOString(),
    recipe: input.recipe,
    origin: input.origin,
    rating: input.rating,
    comment: input.comment?.trim() ?? '',
  }

  // Zapis szczegółowej oceny
  ratings.push(record)

  // Aktualizacja statystyk według rodzaju przepisu
  if (input.origin.type === 'database') {
    updateStats(
      summary.database,
      input.rating,
    )
  } else {
    // Aktualizacja łącznych statystyk dla rodzaju przepisu
    updateStats(
      summary[input.origin.type].total,
      input.rating,
    )

    // Aktualizacja statystyk konkretnego modelu
    if (input.origin.model !== null) {
      updateStats(
        summary[input.origin.type][input.origin.model],
        input.rating,
      )
    }
  }

  // Zapis obu plików
  writeJson(ratingsFile, ratings)
  writeJson(summaryFile, summary)

  return {
    id: record.id,
    date: record.date,
    summary,
  }
}
