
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

  // Informacje o odpowiedzi Hydrogen.
  const [isWaitingForHydrogen, setIsWaitingForHydrogen] = useState(false);
  const [hydrogenMessage, setHydrogenMessage] = useState('');

  // Identyfikator ostatniej konwersacji.
  const [conversationId, setConversationId] = useState(null);

  // Kontrola sprawdzania poprzednich zapytań.
  const stopPollingRef = useRef(null);
  const requestSequenceRef = useRef(0);

  // Zatrzymanie sprawdzania Hydrogen po odmontowaniu ekranu.
  useEffect(() => {
    return () => {
      stopPollingRef.current?.();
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

    // Zatrzymujemy sprawdzanie poprzedniego zapytania.
    stopPollingRef.current?.();
    stopPollingRef.current = null;

    // Nowy identyfikator zapytania w aplikacji.
    requestSequenceRef.current += 1;
    const currentRequest = requestSequenceRef.current;

    setIsGenerating(true);
    setError('');
    setRecipes([]);
    setSelectedRecipe(null);

    setIsWaitingForHydrogen(false);
    setHydrogenMessage('');

    try {
      // Pobieramy aktualną listę z propsów.
      const message = products
        .split('\n')
        .map(item => item.trim())
        .filter(item => item.length > 0);

      const result = await requestRecipes({
        message,
        conversationId,

        // Wywoływane, gdy Hydrogen odpowie później.
        onHydrogenUpdate: hydrogenResult => {
          if (currentRequest !== requestSequenceRef.current) {
            return;
          }

          console.log('Otrzymano późniejszą odpowiedź Hydrogen.');

          setRecipes(hydrogenResult.recipes);

          if (hydrogenResult.conversationId) {
            setConversationId(hydrogenResult.conversationId);
          }

          setHydrogenMessage(
            'Otrzymano odpowiedź Gemini Hydrogen. Przepisy zostały zaktualizowane.',
          );
        },

        // Informacja o zakończeniu sprawdzania.
        onHydrogenFinished: status => {
          if (currentRequest !== requestSequenceRef.current) {
            return;
          }

          setIsWaitingForHydrogen(false);

          if (status === 'error') {
            setHydrogenMessage(
              'Hydrogen nie zwrócił odpowiedzi. Pozostawiono przepisy z modelu zapasowego.',
            );
          } else if (status === 'connection_error') {
            setHydrogenMessage(
              'Nie udało się sprawdzić późniejszej odpowiedzi Hydrogen. Pozostawiono przepisy zapasowe.',
            );
          } else if (status === 'timeout') {
            setHydrogenMessage(
              'Zakończono oczekiwanie na odpowiedź Hydrogen. Pozostawiono przepisy zapasowe.',
            );
          }
        },
      });

      // Ignorujemy wynik, jeśli zapytanie zostało zastąpione nowszym.
      if (currentRequest !== requestSequenceRef.current) {
        result.stopPolling();
        return;
      }

      // Wyświetlamy pierwszą odpowiedź.
      setRecipes(result.recipes);

      if (result.conversationId) {
        setConversationId(result.conversationId);
      }

      // Informacja o fallbacku.
      if (result.fallbackReason === 'timeout') {
        setIsWaitingForHydrogen(result.waitingForHydrogen);

        if (result.waitingForHydrogen) {
          setHydrogenMessage(
            'Wyświetlasz przepisy z modelu zapasowego. Oczekuję jeszcze na odpowiedź Gemini Hydrogen...',
          );
        } else {
          setHydrogenMessage(
            'Hydrogen zakończył działanie błędem. Pozostawiono przepisy z modelu zapasowego.',
          );
        }
      }

      // Zapamiętujemy funkcję pozwalającą zatrzymać sprawdzanie.
      stopPollingRef.current = result.stopPolling;

    } catch (err) {
      console.error('Błąd wyszukiwania przepisów:', err);

      if (currentRequest === requestSequenceRef.current) {
        setError(
          err.message || 'Wystąpił błąd podczas wyszukiwania przepisów.',
        );
      }

    } finally {
      if (currentRequest === requestSequenceRef.current) {
        setIsGenerating(false);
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

  // Aktualna lista składników do przekazania kartom przepisów.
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
                key={index}
                recipe={recipe}
                fridgeProducts={fridgeProducts}
                onPress={() => setSelectedRecipe(recipe)}
              />
            ))}
          </View>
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
});

export default MainRecommend;
