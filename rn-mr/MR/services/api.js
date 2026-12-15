
const API_BASE_URL = 'https://cristiano-fleury-vitally.ngrok-free.dev';

// Wspólna funkcja do wysyłania żądań HTTP
async function postRequest(endpoint, body) {
  let response;

  try {
    response = await fetch(`${API_BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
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

// Wysyłanie zapytania do Gemini
export async function sendChatRequest(message, conversationId) {
  return postRequest('/api/chat', {
    message,
    ...(conversationId ? { conversationId } : {}),
  });
}

// Sprawdzanie późniejszej odpowiedzi Hydrogen
export async function getHydrogenResult(requestId) {
  let response;

  try {
    response = await fetch(
      `${API_BASE_URL}/api/chat/result/${encodeURIComponent(requestId)}`,
    );
  } catch (error) {
    throw new Error(
      error.message === 'Network request failed'
        ? 'Nie można połączyć się z serwerem.'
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
      data.error || 'Nie udało się sprawdzić wyniku Hydrogen.',
    );
  }

  return data;
}
