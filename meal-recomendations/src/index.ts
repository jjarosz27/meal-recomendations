
import { Hono } from 'hono'
import { Database } from 'bun:sqlite'
import { resolve } from 'node:path'

import { runHybridStage } from './services/gemini'
import {
  saveRating,
  validateRatingInput,
  type RatingInput,
} from './services/ratings'

const app = new Hono()

// --------------------------------------------------
// USTAWIENIA
// --------------------------------------------------

const HIGH_MATCH_THRESHOLD = 0.8
const LOW_MATCH_THRESHOLD = 0.6
const MIN_RECIPES = 3

// Baza danych
const dbPath = resolve(import.meta.dir, '../data/database.sqlite')
const db = new Database(dbPath)

// --------------------------------------------------
// TYPY
// --------------------------------------------------

type Recipe = {
  id: number | string
  'tytuł': string
  'składniki': string[]
  'składniki proste': string[]
  'kroki': string[]
}

type NextStep = 'wait' | 'modification' | 'generation' | 'none'

type Batch = {
  status: 'completed'
  requestId: string
  recipes: Recipe[]
  source: 'database' | 'hydrogen' | 'flash-lite'
  stage: 'database' | 'modification' | 'generation'
  isFinal: boolean
  nextStep: NextStep
  hydrogenStatus: 'pending' | 'completed' | 'error' | null
  modelError?: string
  conversationId?: string
}

type TaskState = {
  requestId: string
  prompt: string
  conversationId?: string
  lowMatchRecipes: Recipe[]
  totalRecipes: number
  nextStage: 'modification' | 'generation' | null
  currentStage: 'modification' | 'generation' | null
  queue: Batch[]
  completed: boolean
}

type RecipeWithMatch = {
  recipe: Recipe
  match: number
}

// --------------------------------------------------
// LOGOWANIE
// --------------------------------------------------

function log(requestId: string, message: string) {
  console.log(`[${requestId}] ${message}`)
}

// --------------------------------------------------
// NORMALIZACJA SKŁADNIKÓW
// --------------------------------------------------

function normalizeIngredient(value: string) {
  return value
    .trim()
    .toLocaleLowerCase('pl-PL')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
}

// --------------------------------------------------
// WYSZUKIWANIE PRZEPISÓW W SQLITE
// --------------------------------------------------

function findRecipesByMatch(userIngredients: Set<string>) {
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

  // Zapytania do pobierania pełnych składników i kroków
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

  const recipesWithMatch: RecipeWithMatch[] =
    Array.from(recipesMap.values()).map((recipe) => {
      const availableCount = recipe.simpleIngredients.filter(
        (ingredient) =>
          userIngredients.has(normalizeIngredient(ingredient)),
      ).length

      const match =
        recipe.simpleIngredients.length > 0
          ? availableCount / recipe.simpleIngredients.length
          : 0

      const ingredients = getIngredients.all(recipe.id) as {
        name: string
      }[]

      const steps = getSteps.all(recipe.id) as {
        content: string
      }[]

      return {
        match,
        recipe: {
          id: recipe.id,
          'tytuł': recipe.title,
          'składniki': ingredients.map((item) => item.name),
          'składniki proste': recipe.simpleIngredients,
          'kroki': steps.map((item) => item.content),
        },
      }
    })

  recipesWithMatch.sort((a, b) =>
    a.recipe['tytuł'].localeCompare(b.recipe['tytuł'], 'pl'),
  )

  // Etap pierwszy: dopasowanie >= 80%
  const highMatchRecipes = recipesWithMatch
    .filter((item) => item.match >= HIGH_MATCH_THRESHOLD)
    .map((item) => item.recipe)

  // Etap drugi: dopasowanie >= 60% i < 80%
  const lowMatchRecipes = recipesWithMatch
    .filter(
      (item) =>
        item.match >= LOW_MATCH_THRESHOLD &&
        item.match < HIGH_MATCH_THRESHOLD,
    )
    .map((item) => item.recipe)

  return {
    highMatchRecipes,
    lowMatchRecipes,
  }
}

// --------------------------------------------------
// ZADANIA I KOLEJKA PACZEK
// --------------------------------------------------

const tasks = new Map<string, TaskState>()

const taskExpiration = new Map<
  string,
  ReturnType<typeof setTimeout>
>()

function saveTask(task: TaskState) {
  tasks.set(task.requestId, task)

  const oldTimer = taskExpiration.get(task.requestId)

  if (oldTimer) {
    clearTimeout(oldTimer)
  }

  const timer = setTimeout(() => {
    tasks.delete(task.requestId)
    taskExpiration.delete(task.requestId)
  }, 10 * 60 * 1000)

  taskExpiration.set(task.requestId, timer)
}

function enqueueBatch(task: TaskState, batch: Batch) {
  task.queue.push(batch)

  log(
    task.requestId,
    `Dodano paczkę do kolejki: etap=${batch.stage}, źródło=${batch.source}, liczba przepisów=${batch.recipes.length}`,
  )
}

// --------------------------------------------------
// URUCHAMIANIE ETAPU GEMINI
// --------------------------------------------------

function startGeminiStage(
  task: TaskState,
  stage: 'modification' | 'generation',
) {
  if (task.currentStage !== null || task.completed) {
    return
  }

  if (task.nextStage !== stage) {
    return
  }

  task.nextStage = null
  task.currentStage = stage

  log(task.requestId, `Rozpoczynam etap: ${stage}`)

  let prompt = task.prompt

  // Ścieżki są liczone względem katalogu src.
  let instructionsPath = resolve(
    import.meta.dir,
    '../instructions/instructions.txt',
  )

  if (stage === 'modification') {
    instructionsPath = resolve(
      import.meta.dir,
      '../instructions/instructions-modify.txt',
    )

    prompt = [
      'SKŁADNIKI POSIADANE PRZEZ UŻYTKOWNIKA:',
      task.prompt,
      '',
      'ORYGINALNE PRZEPISY DO MODYFIKACJI:',
      JSON.stringify(task.lowMatchRecipes, null, 2),
    ].join('\n')
  }

  // Cały etap działa w tle.
  // Wyniki trafiają do kolejki, z której aplikacja je pobiera.
  void runHybridStage(
    prompt,
    instructionsPath,
    task.requestId,
    (event) => {
      const recipes = event.recipes ?? []

      // Każdy wynik modelu jest osobną paczką.
      // Wyniki Flash Lite i Hydrogen nie zastępują się.
      task.totalRecipes += recipes.length

      const stageFinished = event.stageFinished

      let nextStep: NextStep = 'wait'
      let isFinal = false

      if (stageFinished) {
        task.currentStage = null

        if (stage === 'modification') {
          if (task.totalRecipes < MIN_RECIPES) {
            nextStep = 'generation'
            task.nextStage = 'generation'
          } else {
            nextStep = 'none'
            task.completed = true
            isFinal = true
          }
        } else {
          // Generowanie jest ostatnim etapem.
          nextStep = 'none'
          task.completed = true
          isFinal = true
        }
      }

      enqueueBatch(task, {
        status: 'completed',
        requestId: task.requestId,
        recipes,
        source: event.source,
        stage,
        isFinal,
        nextStep,
        hydrogenStatus: event.hydrogenStatus,
        modelError: event.modelError,
        conversationId: event.conversationId,
      })

      log(
        task.requestId,
        `Wynik ${event.source}: ${recipes.length} przepisów. Łącznie: ${task.totalRecipes}. Następny krok: ${nextStep}`,
      )
    },
    task.conversationId,
  ).catch((error: any) => {
    log(
      task.requestId,
      `Nieoczekiwany błąd etapu ${stage}: ${error?.message ?? error}`,
    )

    task.currentStage = null
    task.completed = true
    task.nextStage = null

    enqueueBatch(task, {
      status: 'completed',
      requestId: task.requestId,
      recipes: [],
      source: 'hydrogen',
      stage,
      isFinal: true,
      nextStep: 'none',
      hydrogenStatus: 'error',
      modelError: error?.message ?? 'Nieznany błąd',
    })
  })
}

// --------------------------------------------------
// GŁÓWNY ENDPOINT
// --------------------------------------------------

app.get('/', (c) => {
  return c.text('API is running!')
})

// --------------------------------------------------
// PIERWSZE ZAPYTANIE - BAZA DANYCH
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
          (item) =>
            typeof item === 'string' && item.trim().length > 0,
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

    const prompt = userIngredientList.join('\n')

    log(requestId, 'Rozpoczynam wyszukiwanie w SQLite')

    const {
      highMatchRecipes,
      lowMatchRecipes,
    } = findRecipesByMatch(userIngredients)

    log(
      requestId,
      `Przepisy z dopasowaniem >= 80%: ${highMatchRecipes.length}`,
    )

    log(
      requestId,
      `Przepisy z dopasowaniem >= 60% i < 80%: ${lowMatchRecipes.length}`,
    )

    // Jeżeli baza zawiera co najmniej N przepisów,
    // cały proces kończy się na pierwszym etapie.
    if (highMatchRecipes.length >= MIN_RECIPES) {
      log(
        requestId,
        'Znaleziono wystarczającą liczbę przepisów w bazie. Kończę zadanie.',
      )

      return c.json({
        status: 'completed',
        requestId,
        recipes: highMatchRecipes,
        source: 'database',
        stage: 'database',
        isFinal: true,
        nextStep: 'none',
        hydrogenStatus: null,
        totalRecipes: highMatchRecipes.length,
      })
    }

    // Ustalenie następnego etapu
    const nextStage =
      lowMatchRecipes.length > 0
        ? 'modification'
        : 'generation'

    // Tworzenie zadania, które będzie przechowywać
    // wszystkie kolejne paczki i łączną liczbę przepisów.
    const task: TaskState = {
      requestId,
      prompt,
      conversationId,
      lowMatchRecipes,
      totalRecipes: highMatchRecipes.length,
      nextStage,
      currentStage: null,
      queue: [],
      completed: false,
    }

    saveTask(task)

    log(
      requestId,
      `Pierwsza paczka gotowa. Następny etap: ${nextStage}`,
    )

    log(
      requestId,
      `Czas obsługi pierwszego zapytania: ${Date.now() - startTime} ms`,
    )

    // Pierwsza paczka zawiera wyłącznie wyniki z bazy.
    return c.json({
      status: 'completed',
      requestId,
      recipes: highMatchRecipes,
      source: 'database',
      stage: 'database',
      isFinal: false,
      nextStep: nextStage,
      hydrogenStatus: null,
      totalRecipes: highMatchRecipes.length,
    })
  } catch (error: any) {
    log(requestId, `BŁĄD: ${error.message ?? error}`)
    console.error(error)

    return c.json(
      {
        status: 'error',
        error: 'Wystąpił błąd podczas obsługi zapytania',
        requestId,
        recipes: [],
        isFinal: true,
        nextStep: 'none',
      },
      500,
    )
  }
})

// --------------------------------------------------
// URUCHAMIANIE KOLEJNEGO ETAPU
// --------------------------------------------------

app.post('/api/chat/next/:requestId', (c) => {
  const requestId = c.req.param('requestId')
  const task = tasks.get(requestId)

  if (!task) {
    return c.json(
      {
        status: 'error',
        error: 'Nie znaleziono zadania lub zadanie wygasło',
        requestId,
        recipes: [],
        isFinal: true,
        nextStep: 'none',
      },
      404,
    )
  }

  if (task.completed) {
    return c.json({
      status: 'completed',
      requestId,
      recipes: [],
      isFinal: true,
      nextStep: 'none',
      totalRecipes: task.totalRecipes,
    })
  }

  if (task.currentStage !== null) {
    return c.json({
      status: 'pending',
      requestId,
      recipes: [],
      isFinal: false,
      nextStep: 'wait',
      totalRecipes: task.totalRecipes,
    })
  }

  if (!task.nextStage) {
    return c.json({
      status: 'completed',
      requestId,
      recipes: [],
      isFinal: true,
      nextStep: 'none',
      totalRecipes: task.totalRecipes,
    })
  }

  const stage = task.nextStage

  startGeminiStage(task, stage)

  return c.json({
    status: 'pending',
    requestId,
    recipes: [],
    isFinal: false,
    nextStep: 'wait',
    stage,
    totalRecipes: task.totalRecipes,
  })
})

// --------------------------------------------------
// POBIERANIE KOLEJNYCH PACZEK
// --------------------------------------------------

app.get('/api/chat/result/:requestId', (c) => {
  const requestId = c.req.param('requestId')
  const task = tasks.get(requestId)

  if (!task) {
    return c.json(
      {
        status: 'error',
        error: 'Nie znaleziono zadania lub zadanie wygasło',
        requestId,
        recipes: [],
        isFinal: true,
        nextStep: 'none',
      },
      404,
    )
  }

  // Jeżeli kolejka zawiera gotową paczkę,
  // zwracamy tylko jedną paczkę na jedno zapytanie.
  const batch = task.queue.shift()

  if (batch) {
    return c.json({
      ...batch,
      totalRecipes: task.totalRecipes,
    })
  }

  // Zadanie zakończone i nie ma już paczek.
  if (task.completed) {
    return c.json({
      status: 'completed',
      requestId,
      recipes: [],
      isFinal: true,
      nextStep: 'none',
      totalRecipes: task.totalRecipes,
    })
  }

  // Brak gotowej paczki - aplikacja powinna odpytać ponownie.
  return c.json({
    status: 'pending',
    requestId,
    recipes: [],
    isFinal: false,
    nextStep: 'wait',
    totalRecipes: task.totalRecipes,
  })
})

// --------------------------------------------------
// WYSZUKIWANIE PRZEPISÓW - SQLITE
// Dotychczasowy endpoint pozostaje bez zmian.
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


 // --------------------------------------------------
 // OCENIANIE PRZEPISÓW
 // --------------------------------------------------

app.post('/api/ratings', async (c) => {
  const requestId = crypto.randomUUID()

  log(requestId, 'Otrzymano nową ocenę przepisu')

  try {
    const body = await c.req.json()

    log(
      requestId,
      `Otrzymane dane oceny:\n${JSON.stringify(body, null, 2)}`,
    )

    // Walidacja danych
    const validationError = validateRatingInput(body)

    if (validationError) {
      log(requestId, `Nieprawidłowe dane: ${validationError}`)

      return c.json(
        {
          status: 'error',
          error: validationError,
          requestId,
        },
        400,
      )
    }

    const input = body as RatingInput

    // Zapis oceny i aktualizacja statystyk
    const result = saveRating(input)

    log(
      requestId,
      [
        'Ocena została zapisana.',
        `Przepis: ${input.recipe['tytuł']}`,
        `Rodzaj: ${input.origin.type}`,
        `Model: ${input.origin.model ?? 'brak - baza danych'}`,
        `Ocena: ${input.rating}`,
        `Komentarz: ${input.comment?.trim() || 'brak'}`,
      ].join('\n'),
    )

    return c.json({
      status: 'success',
      message: 'Ocena została zapisana',
      requestId,
      ratingId: result.id,
      date: result.date,
    })
  } catch (error: any) {
    log(
      requestId,
      `BŁĄD ZAPISU OCENY: ${error?.message ?? error}`,
    )

    console.error(error)

    return c.json(
      {
        status: 'error',
        error: 'Wystąpił błąd podczas zapisywania oceny',
        requestId,
      },
      500,
    )
  }
})


// --------------------------------------------------
// URUCHOMIENIE SERWERA
// --------------------------------------------------

const port = Number(process.env.PORT ?? 3000)

Bun.serve({
  port,
  fetch: app.fetch,
})

console.log(`API działa na porcie ${port}`)
