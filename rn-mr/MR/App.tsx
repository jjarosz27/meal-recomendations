
import React, { useState, useEffect, useRef } from 'react';
import { View, StyleSheet } from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import AsyncStorage from '@react-native-async-storage/async-storage';

import MainScreen from './screens/MainRecommend';
import FridgeScreen from './screens/Fridge';
import BottomBar from './components/BottomBar';

const STORAGE_KEY = '@PrzepisyApp:fridge';

function AppContent() {
  const [activeScreen, setActiveScreen] = useState('recipes');
  const [products, setProducts] = useState('');
  const [isFridgeLoading, setIsFridgeLoading] = useState(true);

  const insets = useSafeAreaInsets();

  // Kolejka zapisów zapobiega nadpisaniu nowszej listy starszym zapisem.
  const storageWriteQueue = useRef(Promise.resolve());

  // Jednorazowe wczytanie listy przy uruchomieniu aplikacji.
  useEffect(() => {
    const loadProducts = async () => {
      try {
        const savedProducts = await AsyncStorage.getItem(STORAGE_KEY);

        if (savedProducts !== null) {
          setProducts(savedProducts);
        }
      } catch (error) {
        console.error('Błąd wczytywania produktów:', error);
      } finally {
        setIsFridgeLoading(false);
      }
    };

    loadProducts();
  }, []);

  // Aktualizacja wspólnego stanu i automatyczny zapis.
  const handleProductsChange = (text) => {
    setProducts(text);

    storageWriteQueue.current = storageWriteQueue.current
      .catch(() => {})
      .then(() => AsyncStorage.setItem(STORAGE_KEY, text))
      .catch((error) => {
        console.error('Błąd zapisywania produktów:', error);
      });
  };

  return (
    <View style={styles.container}>
      <View
        style={[
          styles.screen,
          { paddingTop: insets.top },
          activeScreen !== 'recipes' && styles.hiddenScreen,
        ]}
      >
        <MainScreen
          products={products}
          isLoading={isFridgeLoading}
        />
      </View>

      <View
        style={[
          styles.screen,
          { paddingTop: insets.top },
          activeScreen !== 'fridge' && styles.hiddenScreen,
        ]}
      >
        <FridgeScreen
          products={products}
          onProductsChange={handleProductsChange}
          isLoading={isFridgeLoading}
        />
      </View>

      <BottomBar
        activeScreen={activeScreen}
        onScreenChange={setActiveScreen}
      />
    </View>
  );
}

function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },

  screen: {
    flex: 1,
  },

  hiddenScreen: {
    display: 'none',
  },
});

export default App;
