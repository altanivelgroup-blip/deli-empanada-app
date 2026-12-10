import React from 'react';
import createContextHook from '@nkzw/create-context-hook';
import { useState, useEffect, useCallback, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Order, Employee, DailyStats, WeeklyStats, MonthlyStats, OrderStatus, NotificationSettings } from '@/types/admin';
import { auth, db } from '@/config/firebase';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { saveCompletedOrderHistoricalSale } from '@/services/reportingService';

const STORAGE_KEYS = {
  ORDERS: 'admin_orders',
  EMPLOYEES: 'admin_employees',
  CURRENT_USER: 'admin_current_user',
  SETTINGS: 'admin_settings',
  PRODUCTION_BASELINE_RESET: 'production_baseline_reset_2026_06_07'
};

const generateMockEmployees = (): Employee[] => [
  {
    id: 'emp_1',
    name: 'Carlos Rodríguez',
    email: 'carlos@deliempanada.com',
    role: 'kitchen',
    isActive: true,
    permissions: {
      viewOrders: true,
      manageOrders: true,
      viewAnalytics: false,
      viewRevenue: false,
      manageEmployees: false
    }
  },
  {
    id: 'mgr_1',
    name: 'María González',
    email: 'maria@deliempanada.com',
    role: 'manager',
    isActive: true,
    permissions: {
      viewOrders: true,
      manageOrders: true,
      viewAnalytics: true,
      viewRevenue: true,
      manageEmployees: true
    }
  },
  {
    id: 'emp_3',
    name: 'Juan Pérez',
    email: 'juan@deliempanada.com',
    role: 'delivery',
    isActive: true,
    permissions: {
      viewOrders: true,
      manageOrders: true,
      viewAnalytics: false,
      viewRevenue: false,
      manageEmployees: false
    }
  }
];

export const [AdminProvider, useAdmin] = createContextHook(() => {
  const [orders, setOrders] = useState<Order[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [currentUser, setCurrentUser] = useState<Employee | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>({
    soundEnabled: true,
    newOrderSound: 'default',
    volume: 0.8
  });

  // Load data from storage
  useEffect(() => {
    const loadData = async () => {
      try {
        const [storedOrders, storedEmployees, storedUser, storedProductionBaselineReset] = await Promise.all([
          AsyncStorage.getItem(STORAGE_KEYS.ORDERS),
          AsyncStorage.getItem(STORAGE_KEYS.EMPLOYEES),
          AsyncStorage.getItem(STORAGE_KEYS.CURRENT_USER),
          AsyncStorage.getItem(STORAGE_KEYS.PRODUCTION_BASELINE_RESET)
        ]);

        if (!storedProductionBaselineReset) {
          await AsyncStorage.multiRemove([STORAGE_KEYS.ORDERS]);
          await AsyncStorage.setItem(STORAGE_KEYS.PRODUCTION_BASELINE_RESET, 'completed');
        }

        const activeStoredOrders = storedProductionBaselineReset ? storedOrders : null;
        const ordersData = activeStoredOrders ? JSON.parse(activeStoredOrders).map((order: any) => ({
          ...order,
          createdAt: new Date(order.createdAt),
          updatedAt: new Date(order.updatedAt)
        })) : [];
        
        const employeesData = storedEmployees ? JSON.parse(storedEmployees) : generateMockEmployees();
        // With Firebase, staff access comes from the Firebase session (checked by Firestore rules),
        // so a saved local user alone is not enough to restore it.
        const userData = storedUser && !auth ? JSON.parse(storedUser) : null;
        if (storedUser && auth) {
          AsyncStorage.removeItem(STORAGE_KEYS.CURRENT_USER);
        }

        setOrders(ordersData);
        setEmployees(employeesData);
        setCurrentUser(userData);

        if (!storedEmployees) {
          AsyncStorage.setItem(STORAGE_KEYS.EMPLOYEES, JSON.stringify(employeesData));
        }
      } catch (error) {
        console.error('Error loading admin data:', error);
        setOrders([]);
        setEmployees(generateMockEmployees());
        setCurrentUser(null);
      } finally {
        setIsLoading(false);
      }
    };

    loadData();
  }, []);

  // Firebase session ended (signed out, token revoked): drop the local staff session too.
  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, (firebaseUser) => {
      if (!firebaseUser) {
        setCurrentUser(null);
        AsyncStorage.removeItem(STORAGE_KEYS.CURRENT_USER);
      }
    });
  }, []);

  // Save orders to storage whenever they change
  useEffect(() => {
    if (!isLoading) {
      AsyncStorage.setItem(STORAGE_KEYS.ORDERS, JSON.stringify(orders));
    }
  }, [orders, isLoading]);

  const updateOrderStatus = useCallback(async (orderId: string, status: OrderStatus, assignedTo?: string) => {
    const completedAt = new Date();
    const orderToSave = orders.find(order => order.id === orderId);

    setOrders(prevOrders => 
      prevOrders.map(order => 
        order.id === orderId 
          ? { 
              ...order, 
              status, 
              updatedAt: completedAt,
              assignedTo: assignedTo || order.assignedTo,
              estimatedTime: status === 'preparing' ? 15 : undefined
            }
          : order
      )
    );

    if (status === 'delivered' && orderToSave) {
      await saveCompletedOrderHistoricalSale(db, {
        ...orderToSave,
        status,
        updatedAt: completedAt,
        completedAt,
      });
    }
  }, [orders]);

  const addNewOrder = useCallback((orderData: Omit<Order, 'id' | 'createdAt' | 'updatedAt' | 'status'>) => {
    const newOrder: Order = {
      ...orderData,
      id: `order_${Date.now()}`,
      status: 'new',
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    setOrders(prevOrders => [newOrder, ...prevOrders]);
    
    // Notification hook intentionally kept quiet for production readiness.
    if (notificationSettings.soundEnabled) {
      return;
    }
  }, [notificationSettings.soundEnabled]);

  const assignOrder = useCallback((orderId: string, employeeId: string) => {
    updateOrderStatus(orderId, 'accepted', employeeId);
  }, [updateOrderStatus]);

  const loginWithFirebase = useCallback(async (email: string, password: string): Promise<{ success: boolean; user?: Employee; error?: string }> => {
    if (!auth) return { success: false, error: 'Credenciales inválidas' };
    try {
      const credential = await signInWithEmailAndPassword(auth, email, password);
      // Staff role and branch are custom claims set by the owner (functions/scripts/set-staff-claims.js).
      const token = await credential.user.getIdTokenResult(true);
      const role = token.claims.role;
      if (token.claims.staff !== true || (role !== 'manager' && role !== 'kitchen')) {
        await signOut(auth);
        return { success: false, error: 'Esta cuenta no tiene acceso de personal' };
      }
      const branch = token.claims.branch;
      const employee: Employee = {
        id: role === 'manager' ? 'mgr_1' : branch === 'nuevo' ? 'emp_2' : 'emp_1',
        name: credential.user.displayName || (role === 'manager' ? 'Gerente' : 'Empleado'),
        email: (credential.user.email || email).toLowerCase(),
        role,
        isActive: true,
        permissions: {
          viewOrders: true,
          manageOrders: true,
          viewAnalytics: role === 'manager',
          viewRevenue: role === 'manager',
          manageEmployees: role === 'manager'
        }
      };
      setCurrentUser(employee);
      AsyncStorage.setItem(STORAGE_KEYS.CURRENT_USER, JSON.stringify(employee));
      return { success: true, user: employee };
    } catch {
      return { success: false, error: 'Credenciales inválidas' };
    }
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<{ success: boolean; user?: Employee; error?: string }> => {
    if (auth) {
      return loginWithFirebase(email, password);
    }

    // Without Firebase configured (preview only): local demo login. It reaches no real orders.
    const credentials = {
      'maria@deliempanada.com': { password: 'admin123', role: 'manager', name: 'María González', id: 'mgr_1' },
      'employee1@deliempanada.com': { password: 'work123', role: 'kitchen', name: 'Empleado Norte', id: 'emp_1' },
      'employee2@deliempanada.com': { password: 'work123', role: 'kitchen', name: 'Empleado Sur', id: 'emp_2' }
    };

    const credential = credentials[email as keyof typeof credentials];
    if (credential && credential.password === password) {
      const employee: Employee = {
        id: credential.id,
        name: credential.name,
        email: email,
        role: credential.role as 'kitchen' | 'manager',
        isActive: true,
        permissions: {
          viewOrders: true,
          manageOrders: true,
          viewAnalytics: credential.role === 'manager',
          viewRevenue: credential.role === 'manager',
          manageEmployees: credential.role === 'manager'
        }
      };
      
      setCurrentUser(employee);
      AsyncStorage.setItem(STORAGE_KEYS.CURRENT_USER, JSON.stringify(employee));
      return { success: true, user: employee };
    }
    
    return { success: false, error: 'Credenciales inválidas' };
  }, [loginWithFirebase]);

  const logout = useCallback(async () => {
    setCurrentUser(null);
    AsyncStorage.removeItem(STORAGE_KEYS.CURRENT_USER);
    if (auth) {
      try {
        await signOut(auth);
      } catch (error) {
        console.error('Error signing out of Firebase:', error);
      }
    }
  }, []);

  // Analytics functions
  const getDailyStats = useCallback((): DailyStats => {
    const today = new Date();
    const todayOrders = orders.filter(order => {
      const orderDate = new Date(order.createdAt);
      return orderDate.toDateString() === today.toDateString();
    });

    const completedOrders = todayOrders.filter(order => order.status === 'delivered');
    const pendingOrders = todayOrders.filter(order => ['new', 'accepted', 'preparing', 'ready'].includes(order.status));
    
    const revenue = completedOrders.reduce((sum, order) => sum + order.totalAmount, 0);
    const averageOrderValue = completedOrders.length > 0 ? revenue / completedOrders.length : 0;

    // Calculate top selling items
    const itemCounts: { [key: string]: { quantity: number; revenue: number } } = {};
    completedOrders.forEach(order => {
      order.items.forEach(item => {
        if (!itemCounts[item.name]) {
          itemCounts[item.name] = { quantity: 0, revenue: 0 };
        }
        itemCounts[item.name].quantity += item.quantity;
        itemCounts[item.name].revenue += item.price * item.quantity;
      });
    });

    const topSellingItems = Object.entries(itemCounts)
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.quantity - a.quantity)
      .slice(0, 5);

    // Calculate peak hours
    const hourCounts: { [hour: number]: number } = {};
    todayOrders.forEach(order => {
      const hour = new Date(order.createdAt).getHours();
      hourCounts[hour] = (hourCounts[hour] || 0) + 1;
    });

    const peakHours = Object.entries(hourCounts)
      .map(([hour, count]) => ({ hour: parseInt(hour), orderCount: count }))
      .sort((a, b) => b.orderCount - a.orderCount)
      .slice(0, 3);

    return {
      date: today.toISOString().split('T')[0],
      revenue,
      ordersCompleted: completedOrders.length,
      ordersPending: pendingOrders.length,
      topSellingItems,
      peakHours,
      averageOrderValue
    };
  }, [orders]);

  const getWeeklyStats = useCallback((): WeeklyStats => {
    const today = new Date();
    const weekStart = new Date(today);
    weekStart.setDate(today.getDate() - today.getDay());
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);

    const weekOrders = orders.filter(order => {
      const orderDate = new Date(order.createdAt);
      return orderDate >= weekStart && orderDate <= weekEnd && order.status === 'delivered';
    });

    const dailyRevenue: { date: string; revenue: number }[] = [];
    for (let i = 0; i < 7; i++) {
      const date = new Date(weekStart);
      date.setDate(weekStart.getDate() + i);
      const dayOrders = weekOrders.filter(order => {
        const orderDate = new Date(order.createdAt);
        return orderDate.toDateString() === date.toDateString();
      });
      const revenue = dayOrders.reduce((sum, order) => sum + order.totalAmount, 0);
      dailyRevenue.push({ date: date.toISOString().split('T')[0], revenue });
    }

    const totalRevenue = dailyRevenue.reduce((sum, day) => sum + day.revenue, 0);
    const bestPerformingDay = dailyRevenue.reduce((best, day) => 
      day.revenue > best.revenue ? day : best
    ).date;

    return {
      weekStart: weekStart.toISOString().split('T')[0],
      weekEnd: weekEnd.toISOString().split('T')[0],
      dailyRevenue,
      totalRevenue,
      bestPerformingDay,
      weeklyGrowth: 0,
      popularItems: []
    };
  }, [orders]);

  const getMonthlyStats = useCallback((): MonthlyStats => {
    const today = new Date();
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const monthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0);

    const monthOrders = orders.filter(order => {
      const orderDate = new Date(order.createdAt);
      return orderDate >= monthStart && orderDate <= monthEnd && order.status === 'delivered';
    });

    const totalRevenue = monthOrders.reduce((sum, order) => sum + order.totalAmount, 0);

    return {
      month: today.toLocaleString('es-ES', { month: 'long' }),
      year: today.getFullYear(),
      totalRevenue,
      monthOverMonthGrowth: 0,
      bestSellingProducts: [],
      seasonalTrends: [],
      goalProgress: {
        target: 5000000, // 5M COP target
        achieved: totalRevenue,
        percentage: (totalRevenue / 5000000) * 100
      }
    };
  }, [orders]);

  const contextValue = useMemo(() => ({
    // State
    orders,
    employees,
    currentUser,
    isLoading,
    notificationSettings,
    
    // Actions
    updateOrderStatus,
    addNewOrder,
    assignOrder,
    login,
    logout,
    
    // Analytics
    getDailyStats,
    getWeeklyStats,
    getMonthlyStats,
    
    // Computed values
    newOrders: orders.filter(order => order.status === 'new'),
    activeOrders: orders.filter(order => ['accepted', 'preparing', 'ready'].includes(order.status)),
    completedOrders: orders.filter(order => order.status === 'delivered'),
    
    // Permission helpers
    hasPermission: (permission: keyof NonNullable<Employee['permissions']>) => {
      return currentUser?.permissions?.[permission] || false;
    },
    isManager: currentUser?.role === 'manager',
    isEmployee: currentUser?.role === 'kitchen' || currentUser?.role === 'delivery',
    
    // Settings
    setNotificationSettings
  }), [
    orders,
    employees,
    currentUser,
    isLoading,
    notificationSettings,
    updateOrderStatus,
    addNewOrder,
    assignOrder,
    login,
    logout,
    getDailyStats,
    getWeeklyStats,
    getMonthlyStats,
    setNotificationSettings
  ]);

  return contextValue;
});