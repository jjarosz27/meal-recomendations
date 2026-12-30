
const API_BASE_URL = 'https://cristiano-fleury-vitally.ngrok-free.dev';

// --------------------------------------------------
// WSPÓLNA OBSŁUGA ŻĄDAŃ HTTP
// --------------------------------------------------

async function request(endpoint, options = {}) {
  let response;

  try {
    response = await fetch(`${API_BASE_URL}${endpoint}`, {
      method: options.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
    });
  } catch (error) {
    throw new Error(
      error.message === 'Network request failed'
        ? 'Nie można połączyć się z serwerem. Sprawdź adres i połączenie sieciowe.'
        : error.message,
    );
  }

  let data;

  try {
    data = await response.json();
  } catch (error) {
    throw new Error('Serwer zwrócił nieprawidłową odpowiedź.');
  }

  if (!response.ok) {
    throw new Error(
      data.error || 'Wystąpił błąd komunikacji z serwerem.',
    );
  }

  return data;
}

// --------------------------------------------------
// PIERWSZE ZAPYTANIE
// --------------------------------------------------

export async function sendChatRequest(message, conversationId) {
  return request('/api/chat', {
    method: 'POST',
    body: {
      message,
      ...(conversationId ? { conversationId } : {}),
    },
  });
}

// --------------------------------------------------
// URUCHOMIENIE KOLEJNEGO ETAPU
// --------------------------------------------------

export async function startNextStage(requestId) {
  return request(
    `/api/chat/next/${encodeURIComponent(requestId)}`,
    {
      method: 'POST',
      body: {},
    },
  );
}

// --------------------------------------------------
// POBIERANIE KOLEJNEJ PACZKI WYNIKÓW
// --------------------------------------------------

export async function getChatResult(requestId) {
  return request(
    `/api/chat/result/${encodeURIComponent(requestId)}`,
  );
}

// --------------------------------------------------
// WYSYŁANIE OCENY PRZEPISU
// --------------------------------------------------

export async function sendRecipeRating({
  recipe,
  origin,
  rating,
  comment,
}) {
  return request('/api/ratings', {
    method: 'POST',
    body: {
      recipe,
      origin,
      rating,
      comment,
    },
  });
}
