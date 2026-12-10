import React, { useRef } from 'react';
import { View, Modal, StyleSheet, ActivityIndicator, Text, TouchableOpacity } from 'react-native';
import { WebView } from 'react-native-webview';
import { X } from 'lucide-react-native';

interface WompiCheckoutProps {
  url: string;
  onClose: () => void;
  onSuccess: (transactionId: string, status: 'APPROVED' | 'PENDING' | 'DECLINED' | 'VOIDED' | 'ERROR') => void;
  onError?: (error: string) => void;
}

interface WebViewNavigationState {
  url: string;
}

interface WebViewNativeEvent {
  nativeEvent: {
    url?: string;
    description?: string;
    statusCode?: number;
  };
}

const WOMPI_API_BASE = (process.env.EXPO_PUBLIC_WOMPI_PUBLIC_KEY ?? '').startsWith('pub_test_')
  ? 'https://sandbox.wompi.co/v1'
  : 'https://production.wompi.co/v1';

const WompiCheckout: React.FC<WompiCheckoutProps> = ({ url, onClose, onSuccess, onError }) => {
  const handledTransactionRef = useRef<string | null>(null);

  const handleNavigationStateChange = async (navState: WebViewNavigationState) => {
    const currentUrl = navState.url;

    if (currentUrl.includes('confirmation') || currentUrl.includes('deliempanada.com')) {
      try {
        const urlObj = new URL(currentUrl);
        const transactionId = urlObj.searchParams.get('id');
        
        if (transactionId) {
          if (handledTransactionRef.current === transactionId) return;
          handledTransactionRef.current = transactionId;
          await verifyTransaction(transactionId);
        } else if (onError) {
          onError('No se pudo obtener el ID de transacción');
        }
      } catch (error) {
        console.error('[WompiCheckout] Error processing redirect:', error);
        if (onError) {
          onError('Error al procesar el pago');
        }
      }
    }
  };

  const verifyTransaction = async (transactionId: string) => {
    try {
      const response = await fetch(
        `${WOMPI_API_BASE}/transactions/${encodeURIComponent(transactionId)}`,
        {
          method: 'GET',
          headers: {
            'Accept': 'application/json',
          },
        }
      );

      if (!response.ok) {
        throw new Error(`API returned status ${response.status}`);
      }

      const data = await response.json();
      const status = data.data?.status;

      if (status === 'APPROVED' || status === 'PENDING' || status === 'DECLINED' || status === 'VOIDED' || status === 'ERROR') {
        onSuccess(transactionId, status);
      } else if (onError) {
        onError('Estado de pago desconocido. Por favor contacta soporte.');
      }
    } catch (error) {
      console.error('[WompiCheckout] Error verifying transaction:', error);
      if (onError) {
        onError('Error al verificar el pago. Por favor contacta soporte.');
      }
    }
  };

  const handleError = (syntheticEvent: WebViewNativeEvent) => {
    console.error('[WompiCheckout] WebView error:', syntheticEvent.nativeEvent.description ?? 'Unknown error');
  };

  const handleHttpError = (syntheticEvent: WebViewNativeEvent) => {
    console.error('[WompiCheckout] HTTP error:', syntheticEvent.nativeEvent.statusCode ?? 'Unknown status');
  };

  return (
    <Modal visible={true} animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalContainer}>
        <View style={styles.header}>
          <Text style={styles.headerTitle}>Pago Seguro - Wompi</Text>
          <TouchableOpacity onPress={onClose} style={styles.closeButton}>
            <X size={24} color="#333333" />
          </TouchableOpacity>
        </View>
        <WebView
          source={{ uri: url }}
          style={styles.webview}
          onNavigationStateChange={handleNavigationStateChange}
          onError={handleError}
          onHttpError={handleHttpError}
          startInLoadingState={true}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          thirdPartyCookiesEnabled={true}
          sharedCookiesEnabled={true}
          renderLoading={() => (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color="#CC0000" />
              <Text style={styles.loadingText}>Cargando pasarela de pago...</Text>
            </View>
          )}
        />
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalContainer: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#EEEEEE',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#333333',
  },
  closeButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webview: {
    flex: 1,
  },
  loadingContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
  },
  loadingText: {
    marginTop: 16,
    fontSize: 16,
    color: '#666666',
  },
});

export default WompiCheckout;