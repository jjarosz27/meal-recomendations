
import { Hono } from 'hono'
import { Database } from 'bun:sqlite'
import { resolve } from 'node:path'

import {
  generateGeminiResponse,
  getHydrogenResult,
} from './services/gemini'

const app = new Hono()

// Baza danych
const dbPath = resolve(import.meta.dir, '../data/database.sqlite')
const db = new Database(dbPath)

// Logowanie
function log(requestId: string, message: string) {
  console.log(`[${requestId}] ${message}`)
}

// Normalizacja składników
function normalizeIngredient(value: string) {
  return value
    .trim()
    .toLocaleLowerCase('pl-PL')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}
// Wyszukiwanie przepisów, których wszystkie składniki użytkownik posiada
function findCompleteRecipes(userIngredients: Set<string>) {
  const rows = db.query(`
    SELECT
      r.id AS recipe_id,
      r.title AS recipe_title,
      hi.name AS ingredient_name
    FROM recipes r
    INNER JOIN hidden_ingredients hi
      ON hi.recipe_id = r.id
    ORDER BY r.id, hi.position
  `).all() as {
    recipe_id: number
    recipe_title: string
    ingredient_name: string
  }[]

  // Grupowanie składników według przepisów
  const recipesMap = new Map<
    number,
    {
      id: number
      title: string
      simpleIngredients: string[]
    }
  >()

  for (const row of rows) {
    if (!recipesMap.has(row.recipe_id)) {
      recipesMap.set(row.recipe_id, {
        id: row.recipe_id,
        title: row.recipe_title,
        simpleIngredients: [],
      })
    }

    recipesMap
      .get(row.recipe_id)!
      .simpleIngredients.push(row.ingredient_name)
  }

  // Pobieranie pełnych składników i kroków
  const getIngredients = db.query(`
    SELECT name
    FROM ingredients
    WHERE recipe_id = ?
    ORDER BY position ASC
  `)

  const getSteps = db.query(`
    SELECT content
    FROM steps
    WHERE recipe_id = ?
    ORDER BY position ASC
  `)

  // Pozostawiamy wyłącznie przepisy, w których
  // użytkownik posiada KAŻDY składnik prosty.
  const completeRecipes = Array.from(recipesMap.values())
    .filter((recipe) =>
      recipe.simpleIngredients.every((ingredient) =>
        userIngredients.has(normalizeIngredient(ingredient)),
      ),
    )
    .sort((a, b) => a.title.localeCompare(b.title, 'pl'))

  // Przygotowanie formatu zgodnego z aplikacją
  return completeRecipes.map((recipe) => {
    const ingredients = getIngredients.all(recipe.id) as {
      name: string
    }[]

    const steps = getSteps.all(recipe.id) as {
      content: string
    }[]

    return {
      id: recipe.id,
      'tytuł': recipe.title,
      'składniki': ingredients.map((item) => item.name),
      'składniki proste': recipe.simpleIngredients,
      'kroki': steps.map((item) => item.content),
    }
  })
}

// Główny endpoint
app.get('/', (c) => {
  return c.text('API is running!')
})

// --------------------------------------------------
// GENEROWANIE PRZEPISÓW - GEMINI
// --------------------------------------------------


app.post('/api/chat', async (c) => {
  const requestId = crypto.randomUUID()
  const startTime = Date.now()

  log(requestId, 'Otrzymano nowe zapytanie /api/chat')

  try {
    const body = await c.req.json()
    const { message, conversationId } = body

    log(
      requestId,
      `Otrzymano JSON z aplikacji:\n${JSON.stringify(body, null, 2)}`,
    )

    // Walidacja wiadomości
    if (
      !message ||
      (!Array.isArray(message) && typeof message !== 'string')
    ) {
      return c.json(
        {
          error: 'Message is required',
          requestId,
        },
        400,
      )
    }

    if (
      Array.isArray(message) &&
      (
        message.length === 0 ||
        !message.every(
          (item) => typeof item === 'string' && item.trim().length > 0,
        )
      )
    ) {
      return c.json(
        {
          error: 'Message must contain non-empty strings',
          requestId,
        },
        400,
      )
    }

    if (typeof message === 'string' && !message.trim()) {
      return c.json(
        {
          error: 'Message is required',
          requestId,
        },
        400,
      )
    }

    if (
      conversationId !== undefined &&
      typeof conversationId !== 'string'
    ) {
      return c.json(
        {
          error: 'conversationId must be a string',
          requestId,
        },
        400,
      )
    }

    // Przygotowanie listy składników użytkownika
    const userIngredientList = Array.isArray(message)
      ? message
      : message.split('\n').filter((item: string) => item.trim())

    const userIngredients = new Set(
      userIngredientList.map(normalizeIngredient),
    )

    log(requestId, 'Rozpoczynam wyszukiwanie w SQLite')

    // Najpierw próbujemy znaleźć kompletne przepisy w bazie
    const databaseRecipes = findCompleteRecipes(userIngredients)

    log(
      requestId,
      `Znaleziono kompletnych przepisów w SQLite: ${databaseRecipes.length}`,
    )

    // Jeżeli znaleziono przepisy, nie uruchamiamy Gemini
    if (databaseRecipes.length > 0) {
      log(requestId, 'Zwracam przepisy z SQLite. Gemini nie zostanie uruchomione.')

      log(
        requestId,
        `Czas obsługi: ${Date.now() - startTime} ms`,
      )

      return c.json({
        response: JSON.stringify(databaseRecipes),
        conversationId,
        modelUsed: 'sqlite',
        source: 'database',
        fallback: false,
        fallbackReason: null,
        hydrogenStatus: null,
        requestId,
      })
    }

    // Nie znaleziono kompletnych przepisów - uruchamiamy Gemini
    log(requestId, 'Brak kompletnych przepisów w SQLite. Uruchamiam Gemini.')

    const prompt = Array.isArray(message)
      ? message.join('\n')
      : message

    log(requestId, `Długość wiadomości: ${prompt.length}`)
    log(requestId, 'Przekazuję zapytanie do modułu Gemini')

    const result = await generateGeminiResponse(
      prompt,
      conversationId,
      requestId,
    )

    log(
      requestId,
      `Odpowiedź przygotowana przez: ${result.modelUsed}`,
    )

    log(
      requestId,
      `Czas obsługi: ${Date.now() - startTime} ms`,
    )

    return c.json({
      ...result,
      source: 'ai',
    })

  } catch (error: any) {
    log(requestId, `BŁĄD: ${error.message ?? error}`)

    console.error(error)

    return c.json(
      {
        error: 'Wystąpił błąd podczas obsługi zapytania',
        requestId,
      },
      500,
    )
  }
})


// --------------------------------------------------
// SPRAWDZANIE PÓŹNIEJSZEJ ODPOWIEDZI HYDROGEN
// --------------------------------------------------

app.get('/api/chat/result/:requestId', (c) => {
  const requestId = c.req.param('requestId')

  const result = getHydrogenResult(requestId)

  if (result.status === 'completed') {
    return c.json({
      status: 'completed',
      response: result.response,
      conversationId: result.conversationId,
    })
  }

  if (result.status === 'pending') {
    return c.json({
      status: 'pending',
    })
  }

  return c.json({
    status: 'error',
    error: result.error ?? 'Hydrogen nie zwrócił odpowiedzi',
  })
})

// --------------------------------------------------
// WYSZUKIWANIE PRZEPISÓW - SQLITE
// --------------------------------------------------

app.post('/api/search', async (c) => {
  const requestId = crypto.randomUUID()
  const startTime = Date.now()

  log(requestId, 'Otrzymano nowe zapytanie /api/search')

  try {
    const body = await c.req.json()
    const { message } = body

    log(
      requestId,
      `Otrzymano JSON z aplikacji:\n${JSON.stringify(body, null, 2)}`,
    )

    // Walidacja
    if (
      !Array.isArray(message) ||
      message.length === 0 ||
      !message.every(
        (item) => typeof item === 'string' && item.trim().length > 0,
      )
    ) {
      return c.json(
        {
          error: 'Message must be a non-empty array of strings',
          requestId,
        },
        400,
      )
    }

    // Normalizacja składników użytkownika
    const userIngredients = new Set(
      message.map(normalizeIngredient),
    )

    // Pobranie przepisów i ich składników prostych
    const rows = db.query(`
      SELECT
        r.id AS recipe_id,
        r.title AS recipe_title,
        hi.name AS ingredient_name
      FROM recipes r
      INNER JOIN hidden_ingredients hi
        ON hi.recipe_id = r.id
      ORDER BY r.id, hi.position
    `).all() as {
      recipe_id: number
      recipe_title: string
      ingredient_name: string
    }[]

    // Grupowanie składników prostych według przepisów
    const recipesMap = new Map<
      number,
      {
        id: number
        title: string
        simpleIngredients: string[]
      }
    >()

    for (const row of rows) {
      if (!recipesMap.has(row.recipe_id)) {
        recipesMap.set(row.recipe_id, {
          id: row.recipe_id,
          title: row.recipe_title,
          simpleIngredients: [],
        })
      }

      recipesMap
        .get(row.recipe_id)!
        .simpleIngredients.push(row.ingredient_name)
    }

    // Przygotowane zapytania do pobierania danych przepisów
    const getIngredients = db.query(`
      SELECT name
      FROM ingredients
      WHERE recipe_id = ?
      ORDER BY position ASC
    `)

    const getSteps = db.query(`
      SELECT content
      FROM steps
      WHERE recipe_id = ?
      ORDER BY position ASC
    `)

    // Tworzenie wyników
    const results = Array.from(recipesMap.values()).map((recipe) => {
      const simpleIngredients = recipe.simpleIngredients

      const availableCount = simpleIngredients.filter(
        (ingredient) => userIngredients.has(
          normalizeIngredient(ingredient),
        ),
      ).length

      const missingCount =
        simpleIngredients.length - availableCount

      const ingredients = getIngredients.all(recipe.id) as {
        name: string
      }[]

      const steps = getSteps.all(recipe.id) as {
        content: string
      }[]

      return {
        id: recipe.id,
        'tytuł': recipe.title,
        'składniki': ingredients.map((item) => item.name),
        'składniki proste': simpleIngredients,
        'kroki': steps.map((item) => item.content),

        // Pola pomocnicze do sortowania
        _availableCount: availableCount,
        _missingCount: missingCount,
      }
    })

    // Najpierw przepisy z najmniejszą liczbą brakujących składników
    results.sort((a, b) => {
      if (a._missingCount !== b._missingCount) {
        return a._missingCount - b._missingCount
      }

      if (a._availableCount !== b._availableCount) {
        return b._availableCount - a._availableCount
      }

      return a['tytuł'].localeCompare(b['tytuł'], 'pl')
    })

    // Usuwamy pomocnicze pola sortowania
    const finalResults = results.map(
      ({ _availableCount, _missingCount, ...recipe }) => recipe,
    )

    log(requestId, `Znaleziono przepisów: ${finalResults.length}`)

    log(
      requestId,
      `Czas wyszukiwania: ${Date.now() - startTime} ms`,
    )

    return c.json({
      response: JSON.stringify(finalResults),
    })

  } catch (error: any) {
    log(requestId, `BŁĄD: ${error.message ?? error}`)

    console.error(error)

    return c.json(
      {
        error: 'Wystąpił błąd podczas wyszukiwania przepisów',
        requestId,
      },
      500,
    )
  }
})

// Uruchomienie serwera
const port = Number(process.env.PORT ?? 3000)

Bun.serve({
  port,
  fetch: app.fetch,
})

console.log(`API działa na porcie ${port}`)
