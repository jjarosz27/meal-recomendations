
import { GoogleGenAI } from '@google/genai'
import { readFileSync } from 'node:fs'

// Modele
const PRIMARY_MODEL = 'gemini-4-hydrogen'
const FALLBACK_MODEL = 'gemini-3.5-flash-lite'

// Limit oczekiwania na Hydrogen
const HYDROGEN_TIMEOUT = 30_000

// Klient Gemini
const apiKey = process.env.GEMINI_API_KEY

if (!apiKey) {
  throw new Error('Brak GEMINI_API_KEY w pliku .env')
}

const ai = new GoogleGenAI({
  apiKey,
  httpOptions: {
    retryOptions: {
      attempts: 1,
    },
  },
})

// --------------------------------------------------
// TYPY
// --------------------------------------------------

type ParsedModelResult = {
  response: string
  recipes: any[]
  conversationId: string
}

type ModelEvent = {
  source: 'hydrogen' | 'flash-lite'
  recipes: any[]
  conversationId?: string
  hydrogenStatus: 'pending' | 'completed' | 'error'
  stageFinished: boolean
  modelError?: string
}

type ModelAttempt =
  | {
      type: 'success'
      result: ParsedModelResult
    }
  | {
      type: 'error'
      error: any
    }

// --------------------------------------------------
// ODCZYT ODPOWIEDZI JSON
// --------------------------------------------------

function parseRecipes(response: string): any[] {
  let cleanResponse = response.trim()

  // Usuwanie znaczników bloków Markdown,
  // jeżeli model je dodał.
  cleanResponse = cleanResponse
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()

  // Próba wyodrębnienia tablicy JSON.
  // Przydaje się, gdy model doda tekst przed lub za JSON-em.
  const startIndex = cleanResponse.indexOf('[')
  const endIndex = cleanResponse.lastIndexOf(']')

  if (startIndex !== -1 && endIndex > startIndex) {
    cleanResponse = cleanResponse.slice(
      startIndex,
      endIndex + 1,
    )
  }

  const parsed = JSON.parse(cleanResponse)

  if (!Array.isArray(parsed)) {
    throw new Error('Odpowiedź Gemini nie jest tablicą JSON')
  }

  return parsed
}

// --------------------------------------------------
// WYSYŁANIE ZAPYTANIA DO KONKRETNEGO MODELU
// --------------------------------------------------

async function askModel(
  model: string,
  message: string,
  systemInstruction: string,
  conversationId?: string,
): Promise<ParsedModelResult> {
  try {
    const interaction = await ai.interactions.create({
      model,
      input: message,
      system_instruction: systemInstruction,
      ...(conversationId
        ? { previous_interaction_id: conversationId }
        : {}),
    })

    console.log(`[RESPONSE] Model: ${model}`)
    console.log(JSON.stringify(interaction, null, 2))
    console.log(`========== KONIEC: ${model} ==========\n`)

    if (!interaction.output_text) {
      throw new Error(
        `Model ${model} nie zwrócił tekstowej odpowiedzi`,
      )
    }

    const recipes = parseRecipes(interaction.output_text)

    return {
      response: interaction.output_text,
      recipes,
      conversationId: interaction.id,
    }
  } catch (error) {
    const errorDetails =
      error instanceof Error
        ? {
            name: error.name,
            message: error.message,
            stack: error.stack,
            ...Object.fromEntries(Object.entries(error)),
          }
        : error

    console.error(`[ERROR] Model: ${model}`)
    console.error(JSON.stringify(errorDetails, null, 2))
    console.error(`========== KONIEC BŁĘDU: ${model} ==========\n`)

    throw error
  }
}

// --------------------------------------------------
// PRÓBA URUCHOMIENIA HYDROGEN
// --------------------------------------------------

async function runHydrogen(
  message: string,
  systemInstruction: string,
  conversationId?: string,
): Promise<ModelAttempt> {
  try {
    console.log(`Uruchamiam ${PRIMARY_MODEL}`)

    const result = await askModel(
      PRIMARY_MODEL,
      message,
      systemInstruction,
      conversationId,
    )

    console.log('Hydrogen zwrócił odpowiedź')

    return {
      type: 'success',
      result,
    }
  } catch (error: any) {
    console.error(
      `Błąd Hydrogen: ${error?.message ?? error}`,
    )

    return {
      type: 'error',
      error,
    }
  }
}

// --------------------------------------------------
// PRÓBA URUCHOMIENIA FLASH LITE
// --------------------------------------------------

async function runFlashLite(
  message: string,
  systemInstruction: string,
  conversationId?: string,
): Promise<ModelAttempt> {
  try {
    console.log(`Uruchamiam fallback ${FALLBACK_MODEL}`)

    const result = await askModel(
      FALLBACK_MODEL,
      message,
      systemInstruction,
      conversationId,
    )

    console.log('Flash Lite zwrócił odpowiedź')

    return {
      type: 'success',
      result,
    }
  } catch (error: any) {
    console.error(
      `Błąd Flash Lite: ${error?.message ?? error}`,
    )

    return {
      type: 'error',
      error,
    }
  }
}

// --------------------------------------------------
// GŁÓWNA OBSŁUGA ETAPU GEMINI
// --------------------------------------------------

export async function runHybridStage(
  message: string,
  instructionsPath: string,
  requestId: string,
  onResult: (event: ModelEvent) => void,
  conversationId?: string,
) {
  // Wczytanie instrukcji właściwych dla danego etapu.
  const systemInstruction = readFileSync(
    instructionsPath,
    'utf8',
  )

  console.log(
    `[${requestId}] Rozpoczynam etap Gemini`,
  )

  // Hydrogen uruchamia się jako pierwszy.
  // Wynik jest przechwytywany, aby błąd nie powodował
  // nieobsłużonego odrzucenia Promise.
  const hydrogenPromise = runHydrogen(
  message,
  systemInstruction,
  conversationId,
)

  // Oczekiwanie maksymalnie 30 sekund.
  let timeoutHandle!: ReturnType<typeof setTimeout>

  const timeoutPromise = new Promise<{
    type: 'timeout'
  }>((resolve) => {
    timeoutHandle = setTimeout(() => {
      resolve({
        type: 'timeout',
      })
    }, HYDROGEN_TIMEOUT)
  })

  const firstResult = await Promise.race([
    hydrogenPromise,
    timeoutPromise,
  ])

  clearTimeout(timeoutHandle)

  // ------------------------------------------------
  // WARIANT 1: HYDROGEN ODPOWIEDZIAŁ NA CZAS
  // ------------------------------------------------

  if (firstResult.type === 'success') {
    console.log(
      `[${requestId}] Hydrogen odpowiedział przed upływem 30 sekund`,
    )

    onResult({
      source: 'hydrogen',
      recipes: firstResult.result.recipes,
      conversationId: firstResult.result.conversationId,
      hydrogenStatus: 'completed',
      stageFinished: true,
    })

    return
  }

  // ------------------------------------------------
  // WARIANT 2: HYDROGEN ZGŁOSIŁ BŁĄD
  // ------------------------------------------------

  if (firstResult.type === 'error') {
    console.log(
      `[${requestId}] Hydrogen zgłosił błąd. Uruchamiam Flash Lite`,
    )

    const fallbackResult = await runFlashLite(
  message,
  systemInstruction,
  conversationId,
)

    if (fallbackResult.type === 'success') {
      onResult({
        source: 'flash-lite',
        recipes: fallbackResult.result.recipes,
        conversationId: fallbackResult.result.conversationId,
        hydrogenStatus: 'error',
        stageFinished: true,
        modelError:
          firstResult.error?.message ??
          'Hydrogen zgłosił błąd',
      })
    } else {
      onResult({
        source: 'flash-lite',
        recipes: [],
        hydrogenStatus: 'error',
        stageFinished: true,
        modelError:
          fallbackResult.error?.message ??
          'Hydrogen i Flash Lite zgłosiły błędy',
      })
    }

    return
  }

  // ------------------------------------------------
  // WARIANT 3: HYDROGEN PRZEKROCZYŁ 30 SEKUND
  // ------------------------------------------------

  console.log(
    `[${requestId}] Hydrogen przekroczył 30 sekund. Uruchamiam Flash Lite`,
  )

  // Flash Lite generuje odpowiedź.
  const fallbackResult = await runFlashLite(
  message,
  systemInstruction,
  conversationId,
)

  // Pierwsza paczka: Flash Lite.
  // Hydrogen nadal pracuje, więc etap nie jest zakończony.
  if (fallbackResult.type === 'success') {
    onResult({
      source: 'flash-lite',
      recipes: fallbackResult.result.recipes,
      conversationId: fallbackResult.result.conversationId,
      hydrogenStatus: 'pending',
      stageFinished: false,
    })
  } else {
    // Nawet jeśli Flash Lite zawiedzie,
    // nadal czekamy na Hydrogen.
    onResult({
      source: 'flash-lite',
      recipes: [],
      hydrogenStatus: 'pending',
      stageFinished: false,
      modelError:
        fallbackResult.error?.message ??
        'Flash Lite zgłosił błąd',
    })
  }

  console.log(
    `[${requestId}] Paczka Flash Lite została przekazana. Czekam na Hydrogen`,
  )

  // ------------------------------------------------
  // OCZEKIWANIE NA PÓŹNIEJSZY WYNIK HYDROGEN
  // ------------------------------------------------

  const hydrogenResult = await hydrogenPromise

  if (hydrogenResult.type === 'success') {
    console.log(
      `[${requestId}] Hydrogen zakończył pracę. Przekazuję drugą paczkę`,
    )

    onResult({
      source: 'hydrogen',
      recipes: hydrogenResult.result.recipes,
      conversationId: hydrogenResult.result.conversationId,
      hydrogenStatus: 'completed',
      stageFinished: true,
    })
  } else {
    console.log(
      `[${requestId}] Hydrogen zakończył pracę błędem`,
    )

    onResult({
      source: 'hydrogen',
      recipes: [],
      hydrogenStatus: 'error',
      stageFinished: true,
      modelError:
        hydrogenResult.error?.message ??
        'Hydrogen zgłosił błąd',
    })
  }
}
