
import React, { useState, useEffect, useRef } from 'react';

import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from 'react-native';

import RecipeCard from '../components/RecipeCard';
import RecipeDetails from './RecipeDetails';

import { requestRecipes } from '../services/recipeRequests';

function MainRecommend({ products, isLoading }) {
  const [recipes, setRecipes] = useState([]);
  const [selectedRecipe, setSelectedRecipe] = useState(null);

  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState('');
  const [hasSearched, setHasSearched] = useState(false);

  // Informacje o aktualnym etapie przetwarzania.
  const [isWaitingForHydrogen, setIsWaitingForHydrogen] = useState(false);
  const [hydrogenMessage, setHydrogenMessage] = useState('');

  // Identyfikator konwersacji.
  const [conversationId, setConversationId] = useState(null);

  // Kontrola aktualnego zapytania.
  const cancellationRef = useRef(null);

  // Zatrzymanie zapytania po odmontowaniu ekranu.
  useEffect(() => {
    return () => {
      if (cancellationRef.current) {
        cancellationRef.current.cancelled = true;
      }
    };
  }, []);

  // --------------------------------------------------
  // WYSYŁANIE ZAPYTANIA
  // --------------------------------------------------

  const generateRecipes = async () => {
    if (!products.trim()) {
      setError('Twoja lodówka jest pusta! Najpierw dodaj produkty.');
      return;
    }

    // Zatrzymujemy poprzednie zapytanie, jeśli jeszcze trwa.
    if (cancellationRef.current) {
      cancellationRef.current.cancelled = true;
    }

    const cancellation = {
      cancelled: false,
    };

    cancellationRef.current = cancellation;

    setIsGenerating(true);
    setError('');
    setRecipes([]);
    setSelectedRecipe(null);
    setHasSearched(true);

    setIsWaitingForHydrogen(false);
    setHydrogenMessage('');

    try {
      // Zamieniamy listę produktów na tablicę.
      const message = products
        .split('\n')
        .map(item => item.trim())
        .filter(item => item.length > 0);

      const result = await requestRecipes({
        message,
        conversationId,
        cancellation,

        // Wywoływane po otrzymaniu każdej nowej paczki.
        onUpdate: update => {
          if (cancellation.cancelled) {
            return;
          }

          // Aktualizujemy całą listę przepisów.
          // Nie tracimy wcześniejszych paczek.
          setRecipes(update.recipes);
        },

        // Informacje o postępie przetwarzania.
        onStatus: status => {
          if (cancellation.cancelled) {
            return;
          }

          switch (status.type) {
            case 'started':
              setHydrogenMessage('Rozpoczęto wyszukiwanie przepisów.');
              break;

            case 'processing':
              setIsWaitingForHydrogen(false);
              setHydrogenMessage(status.message);
              break;

            case 'waiting':
              setIsWaitingForHydrogen(true);
              setHydrogenMessage(status.message);
              break;

            case 'hydrogen_completed':
              setIsWaitingForHydrogen(false);
              setHydrogenMessage(
                'Otrzymano odpowiedź Gemini Hydrogen. Dodano kolejne przepisy.',
              );
              break;

            case 'hydrogen_error':
              setIsWaitingForHydrogen(false);
              setHydrogenMessage(
                'Hydrogen nie zwrócił odpowiedzi. Pozostałe etapy będą kontynuowane.',
              );
              break;

            case 'finished':
              setIsWaitingForHydrogen(false);
              setHydrogenMessage(
                'Zakończono wyszukiwanie przepisów.',
              );
              break;

            default:
              break;
          }
        },
      });

      if (cancellation.cancelled) {
        return;
      }

      // Końcowa lista przepisów.
      setRecipes(result.recipes);

      if (result.conversationId) {
        setConversationId(result.conversationId);
      }

      if (result.recipes.length === 0) {
        setHydrogenMessage(
          'Nie znaleziono żadnych przepisów dla podanych składników.',
        );
      }

    } catch (err) {
      console.error('Błąd wyszukiwania przepisów:', err);

      if (!cancellation.cancelled) {
        setError(
          err.message || 'Wystąpił błąd podczas wyszukiwania przepisów.',
        );
      }

    } finally {
      if (!cancellation.cancelled) {
        setIsGenerating(false);
      }

      if (cancellationRef.current === cancellation) {
        cancellationRef.current = null;
      }
    }
  };

  // --------------------------------------------------
  // WYŚWIETLANIE SZCZEGÓŁÓW PRZEPISU
  // --------------------------------------------------

  if (selectedRecipe !== null) {
    return (
      <RecipeDetails
        recipe={selectedRecipe}
        onBack={() => setSelectedRecipe(null)}
      />
    );
  }

  if (isLoading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#4CAF50" />
      </View>
    );
  }

  // Lista składników do przekazania kartom przepisów.
  const fridgeProducts = products
    .split('\n')
    .map(item => item.trim())
    .filter(item => item.length > 0);

  return (
    <View style={styles.container}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
      >
        <Text style={styles.title}>Przepisy</Text>

        <Text style={styles.description}>
          Znajdź przepisy na podstawie produktów znajdujących się
          w Twojej lodówce.
        </Text>

        <View style={styles.productsContainer}>
          <Text style={styles.sectionTitle}>
            Twoje składniki
          </Text>

          <Text style={styles.products}>
            {products.trim() || 'Brak zapisanych produktów.'}
          </Text>
        </View>

        <TouchableOpacity
          style={[
            styles.button,
            isGenerating && styles.buttonDisabled,
          ]}
          onPress={generateRecipes}
          disabled={isGenerating}
        >
          {isGenerating ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.buttonText}>
              Znajdź przepisy
            </Text>
          )}
        </TouchableOpacity>

        {error !== '' && (
          <Text style={styles.error}>
            {error}
          </Text>
        )}

        {hydrogenMessage !== '' && (
          <Text style={styles.hydrogenMessage}>
            {hydrogenMessage}
          </Text>
        )}

        {isWaitingForHydrogen && (
          <View style={styles.waitingContainer}>
            <ActivityIndicator size="small" color="#4CAF50" />

            <Text style={styles.waitingText}>
              Oczekiwanie na Gemini Hydrogen...
            </Text>
          </View>
        )}

        {recipes.length > 0 && (
          <View style={styles.recipesContainer}>
            <Text style={styles.sectionTitle}>
              Propozycje przepisów ({recipes.length})
            </Text>

            {recipes.map((recipe, index) => (
              <RecipeCard
                key={`${recipe.id ?? 'recipe'}-${index}`}
                recipe={recipe}
                fridgeProducts={fridgeProducts}
                onPress={() => setSelectedRecipe(recipe)}
              />
            ))}
          </View>
        )}

        {hasSearched && recipes.length === 0 && !isGenerating && error === '' && (
          <Text style={styles.emptyMessage}>
            Nie udało się znaleźć przepisów.
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

// --------------------------------------------------
// STYLE
// --------------------------------------------------

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F5F5F5',
  },

  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#F5F5F5',
  },

  scroll: {
    flex: 1,
  },

  content: {
    padding: 20,
    paddingBottom: 30,
  },

  title: {
    fontSize: 26,
    fontWeight: 'bold',
    color: '#222222',
    marginBottom: 10,
  },

  description: {
    fontSize: 14,
    color: '#666666',
    marginBottom: 25,
  },

  productsContainer: {
    marginBottom: 20,
  },

  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#222222',
    marginBottom: 12,
  },

  products: {
    fontSize: 15,
    color: '#444444',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    padding: 15,
  },

  button: {
    backgroundColor: '#4CAF50',
    padding: 16,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 52,
  },

  buttonDisabled: {
    opacity: 0.6,
  },

  buttonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: 'bold',
  },

  error: {
    color: '#D32F2F',
    fontSize: 14,
    marginTop: 15,
  },

  hydrogenMessage: {
    color: '#666666',
    fontSize: 13,
    marginTop: 15,
  },

  waitingContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 12,
  },

  waitingText: {
    color: '#4CAF50',
    fontSize: 13,
    marginLeft: 10,
  },

  recipesContainer: {
    marginTop: 30,
  },

  emptyMessage: {
    color: '#666666',
    fontSize: 14,
    marginTop: 25,
    textAlign: 'center',
  },
});

export default MainRecommend;
