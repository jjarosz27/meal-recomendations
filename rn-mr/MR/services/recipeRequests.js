
import {
  sendChatRequest,
  getHydrogenResult,
} from './api';

// Jak często sprawdzamy Hydrogen.
const POLLING_INTERVAL = 2000;

// Maksymalny czas sprawdzania wyniku Hydrogen.
const MAX_POLLING_TIME = 9 * 60 * 1000;

// --------------------------------------------------
// PARSOWANIE PRZEPISÓW
// --------------------------------------------------

export function parseRecipes(response) {
  if (typeof response !== 'string') {
    throw new Error('Serwer nie zwrócił tekstowej odpowiedzi.');
  }

  let cleanedResponse = response.trim();

  cleanedResponse = cleanedResponse
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  let parsed;

  try {
    parsed = JSON.parse(cleanedResponse);
  } catch (error) {
    const firstArray = cleanedResponse.indexOf('[');
    const firstObject = cleanedResponse.indexOf('{');

    let start;

    if (firstArray === -1) {
      start = firstObject;
    } else if (firstObject === -1) {
      start = firstArray;
    } else {
      start = Math.min(firstArray, firstObject);
    }

    if (start === -1) {
      throw new Error('Nie zwrócono poprawnego JSON.');
    }

    const lastArray = cleanedResponse.lastIndexOf(']');
    const lastObject = cleanedResponse.lastIndexOf('}');

    const end = Math.max(lastArray, lastObject);

    if (end === -1 || end < start) {
      throw new Error('Nie udało się odczytać JSON.');
    }

    parsed = JSON.parse(cleanedResponse.substring(start, end + 1));
  }

  if (!Array.isArray(parsed)) {
    parsed = [parsed];
  }

  if (parsed.length === 0) {
    throw new Error('Nie znaleziono żadnych przepisów.');
  }

  parsed.forEach((recipe, index) => {
    if (
      !recipe ||
      typeof recipe !== 'object' ||
      Array.isArray(recipe) ||
      typeof recipe.tytuł !== 'string' ||
      !Array.isArray(recipe.składniki) ||
      !Array.isArray(recipe.kroki)
    ) {
      throw new Error(
        `Nieprawidłowa struktura przepisu nr ${index + 1}.`,
      );
    }
  });

  return parsed;
}

// --------------------------------------------------
// OPÓŹNIENIE POMIĘDZY SPRAWDZENIAMI
// --------------------------------------------------

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// --------------------------------------------------
// SPRAWDZANIE PÓŹNIEJSZEJ ODPOWIEDZI HYDROGEN
// --------------------------------------------------

function startHydrogenPolling({
  requestId,
  onHydrogenUpdate,
  onHydrogenFinished,
}) {
  let stopped = false;

  const stop = () => {
    stopped = true;
  };

  const poll = async () => {
    const startTime = Date.now();

    try {
      while (!stopped) {
        if (Date.now() - startTime >= MAX_POLLING_TIME) {
          onHydrogenFinished?.('timeout');
          return;
        }

        const result = await getHydrogenResult(requestId);

        if (stopped) {
          return;
        }

        if (result.status === 'pending') {
          await delay(POLLING_INTERVAL);
          continue;
        }

        if (result.status === 'completed') {
          const recipes = parseRecipes(result.response);

          onHydrogenUpdate?.({
            recipes,
            conversationId: result.conversationId,
          });

          onHydrogenFinished?.('completed');
          return;
        }

        if (result.status === 'error') {
          onHydrogenFinished?.('error');
          return;
        }

        throw new Error('Nieznany status odpowiedzi Hydrogen.');
      }
    } catch (error) {
      if (!stopped) {
        console.error('Błąd sprawdzania Hydrogen:', error);
        onHydrogenFinished?.('connection_error');
      }
    }
  };

  poll();

  return stop;
}

// --------------------------------------------------
// GŁÓWNA OBSŁUGA ZAPYTANIA
// --------------------------------------------------

export async function requestRecipes({
  message,
  conversationId,
  onHydrogenUpdate,
  onHydrogenFinished,
}) {
  // Zawsze wysyłamy zapytanie do jednego endpointu.
  const data = await sendChatRequest(message, conversationId);

  // Parsowanie pierwszej odpowiedzi.
  const recipes = parseRecipes(data.response);

  let stopPolling = () => {};
  let waitingForHydrogen = false;

  // Polling tylko wtedy, gdy fallback nastąpił z powodu timeoutu.
  if (
    data.fallback === true &&
    data.fallbackReason === 'timeout' &&
    data.requestId &&
    data.hydrogenStatus !== 'error'
  ) {
    waitingForHydrogen = true;

    stopPolling = startHydrogenPolling({
      requestId: data.requestId,
      onHydrogenUpdate,
      onHydrogenFinished,
    });
  }

  return {
    recipes,
    conversationId: data.conversationId,
    modelUsed: data.modelUsed ?? null,
    fallback: data.fallback ?? false,
    fallbackReason: data.fallbackReason ?? null,
    hydrogenStatus: data.hydrogenStatus ?? null,
    waitingForHydrogen,
    stopPolling,
  };
}
