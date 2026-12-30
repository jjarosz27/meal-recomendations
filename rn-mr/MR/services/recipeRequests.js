
import {
  sendChatRequest,
  startNextStage,
  getChatResult,
} from './api';

// --------------------------------------------------
// USTAWIENIA
// --------------------------------------------------

const POLLING_INTERVAL = 2000;
const MAX_POLLING_TIME = 12 * 60 * 1000;

// --------------------------------------------------
// OPÓŹNIENIE
// --------------------------------------------------

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// --------------------------------------------------
// PARSOWANIE PRZEPISÓW
// --------------------------------------------------

export function parseRecipes(value) {
  if (Array.isArray(value)) {
    return validateRecipes(value);
  }

  if (typeof value !== 'string') {
    throw new Error('Serwer nie zwrócił prawidłowej listy przepisów.');
  }

  let cleanedResponse = value.trim();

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

  return validateRecipes(parsed);
}

// --------------------------------------------------
// SPRAWDZANIE STRUKTURY PRZEPISÓW
// --------------------------------------------------

function validateRecipes(recipes) {
  if (!Array.isArray(recipes)) {
    throw new Error('Otrzymana lista przepisów jest nieprawidłowa.');
  }

  recipes.forEach((recipe, index) => {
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

  return recipes;
}

// --------------------------------------------------
// WYCIĄGANIE PRZEPISÓW Z PACZKI
// --------------------------------------------------

function getRecipesFromBatch(data) {
  if (Array.isArray(data.recipes)) {
    return parseRecipes(data.recipes);
  }

  if (typeof data.response === 'string') {
    return parseRecipes(data.response);
  }

  return [];
}

// --------------------------------------------------
// OKREŚLANIE POCHODZENIA PRZEPISÓW
// --------------------------------------------------

function getRecipeOrigin(data) {
  // Przepis pochodzi bezpośrednio z bazy danych.
  if (
    data.stage === 'database' ||
    data.source === 'database'
  ) {
    return {
      type: 'database',
      model: null,
    };
  }

  // Określenie rodzaju przepisu.
  let type;

  if (data.stage === 'modification') {
    type = 'modified';
  } else if (data.stage === 'generation') {
    type = 'generated';
  } else {
    return null;
  }

  // Określenie wykorzystanego modelu.
  let model;

  if (data.source === 'hydrogen') {
    model = 'gemini-4-hydrogen';
  } else if (data.source === 'flash-lite') {
    model = 'gemini-3.5-flash-lite';
  } else {
    return null;
  }

  return {
    type,
    model,
  };
}

// --------------------------------------------------
// GŁÓWNA OBSŁUGA CAŁEGO PROCESU
// --------------------------------------------------

export async function requestRecipes({
  message,
  conversationId,
  onUpdate,
  onStatus,
  cancellation,
}) {
  const allRecipes = [];

  let currentConversationId = conversationId ?? null;
  let requestId = null;

  const startTime = Date.now();

  // ------------------------------------------------
  // ODBIERANIE I DODAWANIE PACZKI
  // ------------------------------------------------

  const processBatch = data => {
    const recipesFromServer = getRecipesFromBatch(data);

    // Ustalenie pochodzenia przepisów z aktualnej paczki.
    const origin = getRecipeOrigin(data);

    // Każdy przepis otrzymuje własne informacje o pochodzeniu.
    const newRecipes = recipesFromServer.map(recipe => ({
      ...recipe,
      _origin: origin,
    }));

    // Dodajemy nową paczkę do wcześniejszych wyników.
    allRecipes.push(...newRecipes);

    if (data.conversationId) {
      currentConversationId = data.conversationId;
    }

    onUpdate?.({
      recipes: [...allRecipes],
      newRecipes,
      source: data.source ?? null,
      stage: data.stage ?? null,
      hydrogenStatus: data.hydrogenStatus ?? null,
      totalRecipes: data.totalRecipes ?? allRecipes.length,
    });

    // Informacje o stanie Hydrogen.
    if (data.hydrogenStatus === 'pending') {
      onStatus?.({
        type: 'waiting',
        message: 'Oczekiwanie na odpowiedź Gemini Hydrogen...',
      });
    } else if (data.hydrogenStatus === 'completed') {
      onStatus?.({
        type: 'hydrogen_completed',
        message: 'Otrzymano odpowiedź Gemini Hydrogen.',
      });
    } else if (data.hydrogenStatus === 'error') {
      onStatus?.({
        type: 'hydrogen_error',
        message: 'Gemini Hydrogen nie zwrócił poprawnej odpowiedzi.',
      });
    }

    if (data.modelError) {
      console.error('Błąd modelu:', data.modelError);
    }
  };

  // ------------------------------------------------
  // PIERWSZE ZAPYTANIE
  // ------------------------------------------------

  onStatus?.({
    type: 'started',
    message: 'Wyszukiwanie przepisów...',
  });

  const firstResult = await sendChatRequest(
    message,
    conversationId,
  );

  if (cancellation?.cancelled) {
    return {
      cancelled: true,
      recipes: allRecipes,
      conversationId: currentConversationId,
    };
  }

  if (firstResult.status === 'error') {
    throw new Error(
      firstResult.error || 'Nie udało się rozpocząć wyszukiwania.',
    );
  }

  requestId = firstResult.requestId;

  // Pierwsza paczka pochodzi z bazy danych.
  processBatch(firstResult);

  // ------------------------------------------------
  // OBSŁUGA KOLEJNYCH ETAPÓW
  // ------------------------------------------------

  let nextStep = firstResult.nextStep ?? 'none';

  while (
    !cancellation?.cancelled &&
    nextStep !== 'none'
  ) {
    if (Date.now() - startTime >= MAX_POLLING_TIME) {
      throw new Error(
        'Przekroczono maksymalny czas oczekiwania na przepisy.',
      );
    }

    // ----------------------------------------------
    // URUCHOMIENIE MODYFIKACJI LUB GENEROWANIA
    // ----------------------------------------------

    if (
      nextStep === 'modification' ||
      nextStep === 'generation'
    ) {
      if (!requestId) {
        throw new Error('Serwer nie zwrócił identyfikatora zapytania.');
      }

      onStatus?.({
        type: 'processing',
        message:
          nextStep === 'modification'
            ? 'Modyfikowanie istniejących przepisów...'
            : 'Generowanie dodatkowych przepisów...',
      });

      const startResult = await startNextStage(requestId);

      if (cancellation?.cancelled) {
        break;
      }

      if (startResult.status === 'error') {
        throw new Error(
          startResult.error || 'Nie udało się uruchomić kolejnego etapu.',
        );
      }

      nextStep = 'wait';
      continue;
    }

    // ----------------------------------------------
    // OCZEKIWANIE NA KOLEJNĄ PACZKĘ
    // ----------------------------------------------

    if (nextStep === 'wait') {
      const result = await getChatResult(requestId);

      if (cancellation?.cancelled) {
        break;
      }

      if (Date.now() - startTime >= MAX_POLLING_TIME) {
        throw new Error(
          'Przekroczono maksymalny czas oczekiwania na przepisy.',
        );
      }

      if (result.status === 'pending') {
        await delay(POLLING_INTERVAL);
        continue;
      }

      if (result.status === 'error') {
        throw new Error(
          result.error || 'Wystąpił błąd podczas przetwarzania przepisów.',
        );
      }

      if (result.status === 'completed') {
        processBatch(result);

        if (
          result.isFinal === true ||
          result.nextStep === 'none'
        ) {
          nextStep = 'none';
          break;
        }

        nextStep = result.nextStep ?? 'none';
        continue;
      }

      throw new Error('Serwer zwrócił nieznany status odpowiedzi.');
    }

    throw new Error(
      `Nieznany następny etap przetwarzania: ${nextStep}`,
    );
  }

  // ------------------------------------------------
  // ZAKOŃCZENIE
  // ------------------------------------------------

  if (cancellation?.cancelled) {
    return {
      cancelled: true,
      recipes: allRecipes,
      conversationId: currentConversationId,
    };
  }

  onStatus?.({
    type: 'finished',
    message: 'Zakończono wyszukiwanie przepisów.',
  });

  return {
    cancelled: false,
    recipes: allRecipes,
    conversationId: currentConversationId,
  };
}
