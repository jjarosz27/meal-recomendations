
import React, {
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  BackHandler,
  TextInput,
  PanResponder,
} from 'react-native';

import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { sendRecipeRating } from '../services/api';

function RecipeDetails({ recipe, onBack }) {
  const insets = useSafeAreaInsets();

  const isError = recipe.tytuł?.trim().toLowerCase() === 'błąd';

  const ingredients = Array.isArray(recipe.składniki)
    ? recipe.składniki
    : [];

  const steps = Array.isArray(recipe['lista kroków'])
    ? recipe['lista kroków']
    : Array.isArray(recipe.kroki)
      ? recipe.kroki
      : [];

  // ------------------------------------------------
  // STAN OCENY
  // ------------------------------------------------

  const [rating, setRating] = useState(5);
  const [ratingText, setRatingText] = useState('5.0');
  const [comment, setComment] = useState('');

  const [isSending, setIsSending] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const [sliderWidth, setSliderWidth] = useState(0);

  const sliderWidthRef = useRef(0);
  const sliderStartRef = useRef(0);

  const origin = recipe._origin ?? null;

  // ------------------------------------------------
  // ZMIANA OCENY
  // ------------------------------------------------

  const changeRating = value => {
    const normalizedValue = Math.max(
      0,
      Math.min(10, Math.round(value * 10) / 10),
    );

    setRating(normalizedValue);
    setRatingText(normalizedValue.toFixed(1));
  };

  // ------------------------------------------------
  // OBSŁUGA SUWAKA
  // ------------------------------------------------

  const setRatingFromPosition = position => {
    if (sliderWidthRef.current <= 0) {
      return;
    }

    const percentage = Math.max(
      0,
      Math.min(1, position / sliderWidthRef.current),
    );

    changeRating(percentage * 10);
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,

      onPanResponderGrant: event => {
        sliderStartRef.current = event.nativeEvent.locationX;
        setRatingFromPosition(event.nativeEvent.locationX);
      },

      onPanResponderMove: (_, gestureState) => {
        setRatingFromPosition(
          sliderStartRef.current + gestureState.dx,
        );
      },

      onPanResponderTerminationRequest: () => false,
      onPanResponderRelease: () => {},
    }),
  ).current;

  // ------------------------------------------------
  // RĘCZNE WPISYWANIE OCENY
  // ------------------------------------------------

  const handleRatingTextChange = value => {
    setRatingText(value);

    if (value === '') {
      return;
    }

    const normalizedText = value.replace(',', '.');

    // Akceptujemy maksymalnie jedno miejsce po przecinku.
    if (!/^(?:10(?:\.0?)?|[0-9](?:\.[0-9]?)?)$/.test(normalizedText)) {
      return;
    }

    const numericValue = Number(normalizedText);

    if (
      Number.isFinite(numericValue) &&
      numericValue >= 0 &&
      numericValue <= 10
    ) {
      setRating(Math.round(numericValue * 10) / 10);
    }
  };

  const handleRatingBlur = () => {
    if (
      ratingText === '' ||
      !Number.isFinite(Number(ratingText.replace(',', '.'))) ||
      Number(ratingText.replace(',', '.')) < 0 ||
      Number(ratingText.replace(',', '.')) > 10
    ) {
      setRatingText(rating.toFixed(1));
      return;
    }

    const value = Number(ratingText.replace(',', '.'));

    if (Math.round(value * 10) !== value * 10) {
      setRatingText(rating.toFixed(1));
      return;
    }

    changeRating(value);
  };

  // ------------------------------------------------
  // WYSYŁANIE OCENY
  // ------------------------------------------------

  const handleSendRating = async () => {
    if (isSending) {
      return;
    }

    if (!origin) {
      setFeedback({
        type: 'error',
        message: 'Brakuje informacji o pochodzeniu przepisu.',
      });
      return;
    }

    const numericRating = Number(
      ratingText.replace(',', '.'),
    );

    if (
      !Number.isFinite(numericRating) ||
      numericRating < 0 ||
      numericRating > 10 ||
      Math.round(numericRating * 10) !== numericRating * 10
    ) {
      setFeedback({
        type: 'error',
        message: 'Podaj prawidłową ocenę od 0 do 10.',
      });
      return;
    }

    // Usuwamy wewnętrzne metadane z obiektu przepisu.
    // Pochodzenie wysyłamy osobno.
    const {
      _origin,
      ...recipeData
    } = recipe;

    try {
      setIsSending(true);
      setFeedback(null);

      await sendRecipeRating({
        recipe: recipeData,
        origin,
        rating: numericRating,
        comment: comment.trim(),
      });

      setFeedback({
        type: 'success',
        message: 'Ocena została zapisana.',
      });
    } catch (error) {
      setFeedback({
        type: 'error',
        message: error.message || 'Nie udało się wysłać oceny.',
      });
    } finally {
      setIsSending(false);
    }
  };

  // ------------------------------------------------
  // OBSŁUGA SYSTEMOWEGO COFANIA ANDROIDA
  // ------------------------------------------------

  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        onBack();
        return true;
      },
    );

    return () => subscription.remove();
  }, [onBack]);

  // ------------------------------------------------
  // RENDEROWANIE
  // ------------------------------------------------

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backButton}>
          <Text style={styles.backText}>‹ Powrót</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: 30 + insets.bottom },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.title, isError && styles.errorText]}>
          {recipe.tytuł || 'Bez tytułu'}
        </Text>

        <Text style={[styles.sectionTitle, isError && styles.errorText]}>
          Składniki
        </Text>

        {ingredients.map((ingredient, index) => (
          <Text
            key={index}
            style={[styles.ingredient, isError && styles.errorText]}
          >
            • {ingredient}
          </Text>
        ))}

        <View style={styles.divider} />

        <Text style={[styles.sectionTitle, isError && styles.errorText]}>
          Sposób przygotowania
        </Text>

        {steps.map((step, index) => (
          <View key={index} style={styles.stepContainer}>
            <Text style={[styles.stepNumber, isError && styles.errorText]}>
              {index + 1}.
            </Text>

            <Text style={[styles.stepText, isError && styles.errorText]}>
              {step}
            </Text>
          </View>
        ))}

        {/* ---------------------------------------- */}
        {/* OCENIANIE PRZEPISU */}
        {/* ---------------------------------------- */}

        {!isError && (
          <>
            <View style={styles.divider} />

            <Text style={styles.sectionTitle}>
              Oceń przepis
            </Text>

            <Text style={styles.ratingDescription}>
              Jak oceniasz ten przepis w skali od 0 do 10?
            </Text>

            {/* Suwak i pole liczbowe */}

            <View style={styles.ratingRow}>
              <View
                style={styles.sliderContainer}
                onLayout={event => {
                  const width = event.nativeEvent.layout.width;
                  sliderWidthRef.current = width;
                  setSliderWidth(width);
                }}
                {...panResponder.panHandlers}
              >
                <View style={styles.sliderTrack}>
                  <View
                    style={[
                      styles.sliderFill,
                      {
                        width: `${rating * 10}%`,
                      },
                    ]}
                  />
                </View>

                <View
                  style={[
                    styles.sliderThumb,
                    {
                      left: Math.max(
                        0,
                        Math.min(
                          sliderWidth - 20,
                          (rating / 10) * sliderWidth - 10,
                        ),
                      ),
                    },
                  ]}
                />
              </View>

              <TextInput
                style={styles.ratingInput}
                value={ratingText}
                onChangeText={handleRatingTextChange}
                onBlur={handleRatingBlur}
                keyboardType="decimal-pad"
                selectTextOnFocus
                maxLength={4}
              />
            </View>

            <View style={styles.sliderLabels}>
              <Text style={styles.sliderLabel}>0</Text>
              <Text style={styles.sliderLabel}>5</Text>
              <Text style={styles.sliderLabel}>10</Text>
            </View>

            {/* Komentarz */}

            <Text style={styles.commentLabel}>
              Komentarz (opcjonalnie)
            </Text>

            <TextInput
              style={styles.commentInput}
              value={comment}
              onChangeText={setComment}
              placeholder="Napisz, co sądzisz o przepisie..."
              placeholderTextColor="#999999"
              multiline
              textAlignVertical="top"
              maxLength={5000}
            />

            <Text style={styles.characterCount}>
              {comment.length}/5000
            </Text>

            {/* Przycisk wysyłania */}

            <TouchableOpacity
              style={[
                styles.sendButton,
                (isSending || !origin) && styles.disabledButton,
              ]}
              onPress={handleSendRating}
              disabled={isSending || !origin}
            >
              <Text style={styles.sendButtonText}>
                {isSending ? 'Wysyłanie...' : 'Wyślij ocenę'}
              </Text>
            </TouchableOpacity>

            {/* Informacja o wyniku */}

            {feedback && (
              <Text
                style={[
                  styles.feedback,
                  feedback.type === 'success'
                    ? styles.successText
                    : styles.errorText,
                ]}
              >
                {feedback.message}
              </Text>
            )}
          </>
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
  header: {
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  backButton: {
    alignSelf: 'flex-start',
  },
  backText: {
    fontSize: 16,
    color: '#4CAF50',
    fontWeight: 'bold',
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: 20,
    paddingTop: 5,
    paddingBottom: 30,
  },
  title: {
    fontSize: 26,
    fontWeight: 'bold',
    color: '#222222',
    marginBottom: 25,
  },
  sectionTitle: {
    fontSize: 19,
    fontWeight: 'bold',
    color: '#222222',
    marginBottom: 15,
  },
  ingredient: {
    fontSize: 15,
    color: '#333333',
    marginBottom: 10,
  },
  divider: {
    height: 1,
    backgroundColor: '#DDDDDD',
    marginVertical: 25,
  },
  stepContainer: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 18,
  },
  stepNumber: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#4CAF50',
    width: 30,
  },
  stepText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 23,
    color: '#333333',
  },
  ratingDescription: {
    fontSize: 14,
    color: '#666666',
    marginBottom: 20,
  },
  ratingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 15,
  },
  sliderContainer: {
    flex: 1,
    height: 40,
    justifyContent: 'center',
  },
  sliderTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#DDDDDD',
    overflow: 'hidden',
  },
  sliderFill: {
    height: 6,
    backgroundColor: '#4CAF50',
  },
  sliderThumb: {
    position: 'absolute',
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: '#4CAF50',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    elevation: 3,
    top: 10,
  },
  ratingInput: {
    width: 65,
    height: 42,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CCCCCC',
    borderRadius: 8,
    textAlign: 'center',
    fontSize: 17,
    fontWeight: 'bold',
    color: '#222222',
    padding: 5,
  },
  sliderLabels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 2,
    marginRight: 80,
  },
  sliderLabel: {
    fontSize: 12,
    color: '#888888',
  },
  commentLabel: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#333333',
    marginTop: 25,
    marginBottom: 10,
  },
  commentInput: {
    minHeight: 110,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CCCCCC',
    borderRadius: 8,
    padding: 12,
    fontSize: 14,
    color: '#222222',
  },
  characterCount: {
    textAlign: 'right',
    fontSize: 12,
    color: '#888888',
    marginTop: 5,
  },
  sendButton: {
    backgroundColor: '#4CAF50',
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 20,
  },
  disabledButton: {
    opacity: 0.5,
  },
  sendButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: 'bold',
  },
  feedback: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: 15,
    fontWeight: 'bold',
  },
  successText: {
    color: '#2E7D32',
  },
  errorText: {
    color: '#C62828',
  },
});

export default RecipeDetails;
