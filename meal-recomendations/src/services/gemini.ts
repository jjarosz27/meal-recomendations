
import { GoogleGenAI } from '@google/genai'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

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

// Instrukcje systemowe
const instructions = readFileSync(
  resolve(import.meta.dir, '../../instructions/instructions.txt'),
  'utf8',
)

// Informacje o późniejszym wyniku Hydrogen
type HydrogenResult = {
  status: 'pending' | 'completed' | 'error'
  response?: string
  conversationId?: string
  error?: string
}

// Wyniki zapytań oczekujących na Hydrogen
const pendingRequests = new Map<string, HydrogenResult>()

// Usuwanie starych wyników
const requestExpiration = new Map<string, ReturnType<typeof setTimeout>>()

function saveRequest(requestId: string, result: HydrogenResult) {
  pendingRequests.set(requestId, result)

  const oldTimer = requestExpiration.get(requestId)

  if (oldTimer) {
    clearTimeout(oldTimer)
  }

  const timer = setTimeout(() => {
    pendingRequests.delete(requestId)
    requestExpiration.delete(requestId)
  }, 10 * 60 * 1000)

  requestExpiration.set(requestId, timer)
}

// Wysyłanie zapytania do konkretnego modelu
async function askModel(
  model: string,
  message: string,
  conversationId?: string,
) {
 try{
   const interaction = await ai.interactions.create({
    model,
    input: message,
    system_instruction: instructions,
    ...(conversationId
      ? { previous_interaction_id: conversationId }
      : {}),
  })

  console.log(`[RESPONSE] Model: ${model}`);
    console.log(JSON.stringify(interaction, null, 2));
    console.log(`========== KONIEC: ${model} ==========\n`);

  if (!interaction.output_text) {
    throw new Error(`Model ${model} nie zwrócił tekstowej odpowiedzi`)
  }

  return {
    response: interaction.output_text,
    conversationId: interaction.id,
  }
}
catch (error) {
    const errorDetails =
      error instanceof Error
        ? {
            name: error.name,
            message: error.message,
            stack: error.stack,
            ...Object.fromEntries(Object.entries(error)),
          }
        : error;

    console.error(`[ERROR] Model: ${model}`);
    console.error(JSON.stringify(errorDetails, null, 2));
    console.error(`========== KONIEC BŁĘDU: ${model} ==========\n`);

    throw error;
  }
}

// Główna funkcja obsługująca Gemini
export async function generateGeminiResponse(
  message: string,
  conversationId: string | undefined,
  requestId: string,
) {
  console.log(`[${requestId}] Uruchamiam ${PRIMARY_MODEL}`)

  // Rozpoczęcie Hydrogen
  const hydrogenPromise = askModel(
    PRIMARY_MODEL,
    message,
    conversationId,
  )
    .then((result) => {
      console.log(`[${requestId}] Hydrogen zwrócił odpowiedź`)

      saveRequest(requestId, {
        status: 'completed',
        response: result.response,
        conversationId: result.conversationId,
      })

      return {
        type: 'success' as const,
        result,
      }
    })
    .catch((error) => {
      console.error(
        `[${requestId}] Błąd Hydrogen:`,
        error.message ?? error,
      )

      saveRequest(requestId, {
        status: 'error',
        error: error.message ?? 'Nieznany błąd Hydrogen',
      })

      return {
        type: 'error' as const,
        error,
      }
    })

  // Odliczanie 30 sekund
  let timeoutHandle!: ReturnType<typeof setTimeout>

  const timeoutPromise = new Promise<{ type: 'timeout' }>((resolve) => {
    timeoutHandle = setTimeout(() => {
      resolve({ type: 'timeout' })
    }, HYDROGEN_TIMEOUT)
  })

  // Czekamy na Hydrogen albo upływ 30 sekund
  const firstResult = await Promise.race([
    hydrogenPromise,
    timeoutPromise,
  ])

  clearTimeout(timeoutHandle!)

  // Hydrogen odpowiedział przed upływem 30 sekund
  if (firstResult.type === 'success') {
    return {
      response: firstResult.result.response,
      conversationId: firstResult.result.conversationId,
      modelUsed: PRIMARY_MODEL,
      fallback: false,
      fallbackReason: null,
      hydrogenStatus: 'completed',
      requestId,
    }
  }

  // Hydrogen zwrócił błąd
  if (firstResult.type === 'error') {
    console.log(`[${requestId}] Uruchamiam fallback po błędzie Hydrogen`)

    const fallbackResult = await askModel(
      FALLBACK_MODEL,
      message,
      conversationId,
    )

    return {
      response: fallbackResult.response,
      conversationId: fallbackResult.conversationId,
      modelUsed: FALLBACK_MODEL,
      fallback: true,
      fallbackReason: 'hydrogen_error',
      hydrogenStatus: 'error',
      requestId,
    }
  }

  // Minęło 30 sekund - uruchamiamy fallback
  console.log(`[${requestId}] Minęło 30 sekund. Uruchamiam fallback`)

  // Hydrogen nadal pracuje w tle.
  // Jego wynik zostanie zapisany w pendingRequests.

  if (!pendingRequests.has(requestId)) {
  saveRequest(requestId, {
    status: 'pending',
  })
}

  const fallbackResult = await askModel(
    FALLBACK_MODEL,
    message,
    conversationId,
  )

  // Sprawdzamy, czy Hydrogen zdążył odpowiedzieć
  // w trakcie generowania odpowiedzi Flash Lite.
  const hydrogenResult = pendingRequests.get(requestId)

  return {
    response: fallbackResult.response,
    conversationId: fallbackResult.conversationId,
    modelUsed: FALLBACK_MODEL,
    fallback: true,
    fallbackReason: 'timeout',
    hydrogenStatus: hydrogenResult?.status ?? 'pending',
    requestId,
  }
}

// Sprawdzanie późniejszej odpowiedzi Hydrogen
export function getHydrogenResult(requestId: string) {
  return pendingRequests.get(requestId) ?? {
    status: 'error' as const,
    error: 'Nie znaleziono zapytania lub wynik wygasł',
  }
}
