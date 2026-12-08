import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  runTransaction,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { handleFirestoreError, OperationType } from '../../lib/firestoreErrors';
import {
  formatCashShiftFolio,
  formatConsecutiveFolio,
  formatCurrency,
  formatDateInputValue,
  formatInventoryAuditFolio,
  formatLayawayFolio,
  formatSaleReturnFolio,
  generateId,
  getBranchFolioPrefix,
  hashPin,
  isInternalAuthUser,
  normalizeUsername,
  toMillis,
  truncateStr,
} from '../../lib/utils';
import {
  DEFAULT_BRANCH_LIST,
  DEFAULT_BRANDING_CONFIG,
  DEFAULT_PRODUCT_CATEGORIES,
  FIELD_LIMITS,
  FULL_ADMIN_PERMISSIONS,
  USER_ROLE_LABELS,
  type AuditLog,
  type BranchesConfig,
  type BrandingConfig,
  type CashRegisterShift,
  type CategoriesConfig,
  type Customer,
  type InventoryAudit,
  type InventoryAuditItem,
  type Layaway,
  type LayawayPayment,
  type Product,
  type Promotion,
  type PromotionItem,
  type Sale,
  type SaleItem,
  type SaleReturn,
  type SaleReturnItem,
  type StockMap,
  type UserProfile,
} from '../../types/boutique';
import type {
  AuditPayload,
  BulkExcelImportResult,
  IAuthService,
  ICustomerService,
  IDataProvider,
  IInventoryService,
  ILayawayService,
  ILogService,
  IPromotionService,
  ISalesService,
} from '../types';

function buildFirestoreAuditDoc(payload: AuditPayload) {
  return {
    userUid: payload.userUid,
    userName: truncateStr(payload.userName || 'Usuario', FIELD_LIMITS.DISPLAY_NAME_MAX),
    userUsuario: truncateStr(
      normalizeUsername(payload.userUsuario || 'usuario'),
      FIELD_LIMITS.USERNAME_MAX
    ),
    branchId: payload.branchId,
    branchName: truncateStr(payload.branchName || 'General', FIELD_LIMITS.BRANCH_NAME_MAX),
    actionType: payload.actionType,
    description: truncateStr(payload.description, FIELD_LIMITS.AUDIT_DESC_MAX),
    createdAt: serverTimestamp(),
  };
}

const logService: ILogService = {
  async recordAuditLog(payload) {
    const logId = generateId('log');
    const path = `audit_logs/${logId}`;
    try {
      await setDoc(doc(db, 'audit_logs', logId), buildFirestoreAuditDoc(payload));
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  },

  subscribeLogs(limitCount, onData, onError) {
    const safeLimit = Math.min(500, Math.max(1, Math.floor(Number(limitCount) || 50)));
    const q = query(
      collection(db, 'audit_logs'),
      orderBy('createdAt', 'desc'),
      limit(safeLimit)
    );
    return onSnapshot(
      q,
      (snap) => {
        onData(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) })));
      },
      (err) => {
        if (onError) {
          onError(err);
          return;
        }
        handleFirestoreError(err, OperationType.LIST, 'audit_logs');
      }
    );
  },

  subscribePaginatedLogs(options, onData, onError) {
    const requestedPage = Math.max(1, Math.floor(Number(options.page) || 1));
    const pageLimit = Math.min(200, Math.max(1, Math.floor(Number(options.limit) || 50)));
    const q = query(
      collection(db, 'audit_logs'),
      orderBy('createdAt', 'desc'),
      limit(500)
    );
    return onSnapshot(
      q,
      (snap) => {
        const allLogs = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<AuditLog, 'id'>),
        }));
        const searchTerm = options.search?.trim().toLowerCase() || '';
        const userFilter = options.user?.trim() || '';
        const branchFilter = options.branchId || 'all';
        const actionFilter = options.actionType || 'all';
        const dateFrom = options.dateFrom?.trim() || '';
        const dateTo = options.dateTo?.trim() || '';

        const filtered = allLogs.filter((log) => {
          if (userFilter && userFilter !== 'all') {
            const matchesUser =
              log.userUsuario === userFilter ||
              log.userEmail === userFilter ||
              log.userUid === userFilter;
            if (!matchesUser) return false;
          }
          if (branchFilter !== 'all' && log.branchId !== branchFilter) return false;
          if (actionFilter !== 'all' && log.actionType !== actionFilter) return false;
          if (dateFrom || dateTo) {
            const logDate = formatDateInputValue(log.createdAt);
            if (!logDate) return false;
            if (dateFrom && logDate < dateFrom) return false;
            if (dateTo && logDate > dateTo) return false;
          }
          if (searchTerm) {
            const haystack = [
              log.description,
              log.userName,
              log.userUsuario,
              log.actionType,
              log.branchName,
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase();
            if (!haystack.includes(searchTerm)) return false;
          }
          return true;
        });

        const total = filtered.length;
        const totalPages = Math.max(1, Math.ceil(total / pageLimit));
        const page = Math.min(requestedPage, totalPages);
        const start = (page - 1) * pageLimit;
        onData({
          items: filtered.slice(start, start + pageLimit),
          total,
          page,
          limit: pageLimit,
          totalPages,
        });
      },
      (err) => {
        if (onError) {
          onError(err);
          return;
        }
        handleFirestoreError(err, OperationType.LIST, 'audit_logs');
      }
    );
  },
};

const authService: IAuthService = {
  subscribeBranding(onData, onError) {
    return onSnapshot(
      doc(db, 'settings', 'branding'),
      (snap) => {
        if (snap.exists()) {
          onData(snap.data() as BrandingConfig);
        }
      },
      (error) => {
        if (onError) {
          onError(error);
        } else {
          console.warn('Error escuchando identidad de empresa:', error.message);
        }
      }
    );
  },

  subscribeBranches(onData, onError) {
    return onSnapshot(
      doc(db, 'settings', 'branches'),
      (snap) => {
        onData(snap.exists() ? (snap.data() as BranchesConfig) : null);
      },
      (error) => {
        if (onError) {
          onError(error);
        } else {
          console.warn('Error escuchando configuración de sucursales:', error.message);
        }
      }
    );
  },

  subscribeCategories(onData, onError) {
    return onSnapshot(
      doc(db, 'settings', 'categories'),
      (snap) => {
        if (!snap.exists()) {
          onData(null);
          return;
        }
        const data = snap.data() as CategoriesConfig;
        if (Array.isArray(data.items) && data.items.length > 0) {
          onData(data.items.filter((c) => typeof c === 'string' && c.trim().length > 0));
        } else {
          onData(null);
        }
      },
      (error) => {
        if (onError) {
          onError(error);
        } else {
          console.warn('Error escuchando configuración de categorías:', error.message);
        }
      }
    );
  },

  subscribeUsers(onData, onError) {
    return onSnapshot(
      query(collection(db, 'users'), limit(500)),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data())
          .filter((d): d is UserProfile => isInternalAuthUser(d))
          .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        onData(list);
      },
      (error) => {
        if (onError) {
          onError(error);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'users');
      }
    );
  },

  subscribeUserProfile(userId, onData, onError) {
    const userRef = doc(db, 'users', userId);
    return onSnapshot(
      userRef,
      (snap) => {
        if (!snap.exists()) {
          onData(null, 'not_found');
          return;
        }
        const raw = snap.data();
        if (!isInternalAuthUser(raw)) {
          onData(null, 'invalid');
          return;
        }
        if (!raw.activo) {
          onData(null, 'inactive');
          return;
        }
        onData(raw);
      },
      (error) => {
        if (onError) {
          onError(error);
          return;
        }
        handleFirestoreError(error, OperationType.GET, `users/${userId}`);
      }
    );
  },

  async registerInitialAdmin({ nombreCompleto, usuario, pin, defaultBranchId }) {
    const cleanName = truncateStr(nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX);
    const cleanUsuario = normalizeUsername(usuario);

    const existingSnap = await getDocs(query(collection(db, 'users'), limit(500)));
    const hasExistingInternal = existingSnap.docs.some((d) => isInternalAuthUser(d.data()));
    if (hasExistingInternal) {
      throw new Error(
        'Ya existe un administrador registrado. Inicia sesión con tus credenciales.'
      );
    }

    const [pinHash, branchesSnap, brandingSnap, categoriesSnap] = await Promise.all([
      hashPin(pin),
      getDoc(doc(db, 'settings', 'branches')),
      getDoc(doc(db, 'settings', 'branding')),
      getDoc(doc(db, 'settings', 'categories')),
    ]);

    const adminId = generateId('usr');
    const batch = writeBatch(db);

    for (const legacyDoc of existingSnap.docs) {
      if (!isInternalAuthUser(legacyDoc.data())) {
        batch.delete(legacyDoc.ref);
      }
    }

    const adminProfile: UserProfile = {
      id: adminId,
      nombreCompleto: cleanName,
      usuario: cleanUsuario,
      pinHash,
      rol: 'admin',
      sucursalAsignada: defaultBranchId || 'branch_1',
      permisos: FULL_ADMIN_PERMISSIONS,
      modoOscuro: false,
      activo: true,
      operatingScope: 'general',
    };

    batch.set(doc(db, 'users', adminId), {
      ...adminProfile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      lastLoginAt: serverTimestamp(),
    });

    if (!branchesSnap.exists()) {
      batch.set(doc(db, 'settings', 'branches'), {
        items: DEFAULT_BRANCH_LIST,
        updatedAt: serverTimestamp(),
        updatedByUid: adminId,
      });
    }

    if (!categoriesSnap.exists()) {
      batch.set(doc(db, 'settings', 'categories'), {
        items: [...DEFAULT_PRODUCT_CATEGORIES],
        updatedAt: serverTimestamp(),
        updatedByUid: adminId,
      });
    }

    if (!brandingSnap.exists()) {
      batch.set(doc(db, 'settings', 'branding'), {
        ...DEFAULT_BRANDING_CONFIG,
        updatedAt: serverTimestamp(),
        updatedByUid: adminId,
      });
    }

    batch.set(
      doc(db, 'audit_logs', generateId('log')),
      buildFirestoreAuditDoc({
        userUid: adminId,
        userName: cleanName,
        userUsuario: cleanUsuario,
        branchId: 'all',
        branchName: 'Todas las sucursales',
        actionType: 'CREACION_USUARIO',
        description: `Registro inicial de Administrador Maestro ${cleanName} (@${cleanUsuario}).`,
      })
    );

    await batch.commit();
    return { user: adminProfile };
  },

  async loginWithCredentials({ usuario, pin, resolveBranchName }) {
    const cleanUsuario = normalizeUsername(usuario);
    const q = query(collection(db, 'users'), where('usuario', '==', cleanUsuario), limit(5));
    const snap = await getDocs(q);

    const matchedDoc = snap.docs.find((d) => isInternalAuthUser(d.data()));
    if (!matchedDoc) {
      throw new Error('Usuario o contraseña / PIN incorrectos.');
    }

    const userData = matchedDoc.data() as UserProfile;
    const enteredHash = await hashPin(pin);
    if (enteredHash !== userData.pinHash) {
      throw new Error('Usuario o contraseña / PIN incorrectos.');
    }

    if (!userData.activo) {
      throw new Error('Tu cuenta se encuentra suspendida. Contacta a un administrador.');
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'users', userData.id), {
      lastLoginAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const branchName = resolveBranchName(userData.sucursalAsignada);
    batch.set(
      doc(db, 'audit_logs', generateId('log')),
      buildFirestoreAuditDoc({
        userUid: userData.id,
        userName: userData.nombreCompleto,
        userUsuario: userData.usuario,
        branchId: userData.sucursalAsignada,
        branchName,
        actionType: 'INICIO_SESION',
        description: `Inicio de sesión interno de ${userData.nombreCompleto} (@${userData.usuario}) en ${branchName}.`,
      })
    );

    await batch.commit();
    return { user: userData };
  },

  async logout(actor, branchName) {
    await logService.recordAuditLog({
      userUid: actor.id,
      userName: actor.nombreCompleto,
      userUsuario: actor.usuario,
      branchId: actor.sucursalAsignada,
      branchName,
      actionType: 'CIERRE_SESION',
      description: `Cierre de sesión de ${actor.nombreCompleto} (@${actor.usuario}) en ${branchName}.`,
    });
  },

  async toggleTheme(userId, nextDark) {
    try {
      await updateDoc(doc(db, 'users', userId), {
        modoOscuro: nextDark,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${userId}`);
    }
  },

  async setOperatingScope(userId, scope) {
    try {
      await updateDoc(doc(db, 'users', userId), {
        operatingScope: scope,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${userId}`);
    }
  },

  async createUser(input, actor, branchName) {
    const userId = generateId('usr');
    const newProfile: UserProfile = {
      id: userId,
      nombreCompleto: input.nombreCompleto,
      usuario: input.usuario,
      pinHash: input.pinHash,
      rol: input.rol,
      sucursalAsignada: input.sucursalAsignada,
      permisos: input.permisos,
      modoOscuro: false,
      activo: input.activo,
    };

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'users', userId), {
        ...newProfile,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: input.sucursalAsignada,
          branchName,
          actionType: 'CREACION_USUARIO',
          description: `Alta de usuario ${input.nombreCompleto} (@${input.usuario}) como ${USER_ROLE_LABELS[input.rol]} en ${branchName}.`,
        })
      );
      await batch.commit();
      return newProfile;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'users');
    }
  },

  async updateUser(input, actor, branchName) {
    const { targetUser } = input;
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', targetUser.id), {
        nombreCompleto: input.nombreCompleto,
        usuario: input.usuario,
        pinHash: input.pinHash,
        rol: input.isEditingSelf ? targetUser.rol : input.rol,
        sucursalAsignada: input.sucursalAsignada,
        activo: input.isEditingSelf ? true : input.activo,
        permisos: input.isEditingSelf ? FULL_ADMIN_PERMISSIONS : input.permisos,
        updatedAt: serverTimestamp(),
      });

      const pinWasReset = input.pinHash !== targetUser.pinHash;
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: input.sucursalAsignada,
          branchName,
          actionType: 'EDICION_USUARIO',
          description: `Edición de usuario ${input.nombreCompleto} (@${input.usuario}): Rol ${USER_ROLE_LABELS[input.rol]}, Sucursal ${branchName}, Estado ${input.activo ? 'Activo' : 'Suspendido'}${pinWasReset ? ' (PIN restablecido)' : ''}.`,
        })
      );
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${targetUser.id}`);
    }
  },

  async toggleUserPermission({ targetUser, nextPermissions, permLabel, enabled, branchName }, actor) {
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', targetUser.id), {
        permisos: nextPermissions,
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: targetUser.sucursalAsignada,
          branchName,
          actionType: 'CAMBIO_PERMISOS',
          description: `Permiso "${permLabel}" ${enabled ? 'activado' : 'desactivado'} para ${targetUser.nombreCompleto} (@${targetUser.usuario}).`,
        })
      );
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${targetUser.id}`);
    }
  },

  async deleteUser(userId) {
    try {
      await deleteDoc(doc(db, 'users', userId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `users/${userId}`);
    }
  },

  async updateBranding({ companyName, companyLogoUrl }, actor) {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'settings', 'branding'), {
        companyName,
        companyLogoUrl,
        updatedAt: serverTimestamp(),
        updatedByUid: actor.id,
      });
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: 'all',
          branchName: 'Todas las sucursales',
          actionType: 'CONFIGURACION_EMPRESA',
          description: `Actualización de identidad de empresa: Nombre "${companyName}", Logotipo ${companyLogoUrl ? 'configurado' : 'sin logotipo'}.`,
        })
      );
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/branding');
    }
  },
};

const inventoryService: IInventoryService = {
  subscribeProducts(onData, onError) {
    const q = query(collection(db, 'products'), orderBy('name', 'asc'), limit(5000));
    return onSnapshot(
      q,
      (snap) => {
        onData(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Product, 'id'>) })));
      },
      (err) => {
        if (onError) {
          onError(err);
          return;
        }
        handleFirestoreError(err, OperationType.LIST, 'products');
      }
    );
  },

  async findDuplicateSku(sku, excludeProductId) {
    try {
      const dupSnap = await getDocs(
        query(collection(db, 'products'), where('sku', '==', sku), limit(5))
      );
      const found = dupSnap.docs.find((d) => d.id !== excludeProductId);
      if (!found) return null;
      const dupData = found.data() as Partial<Product>;
      return { id: found.id, name: dupData.name };
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, 'products');
    }
  },

  async createProduct(input, actor, branchId, branchName) {
    const prodId = generateId('prod');
    const prodRef = doc(db, 'products', prodId);
    const cleanMarca = truncateStr(input.marca || '', FIELD_LIMITS.BRAND_MAX);
    const newProductRecord: Product = {
      id: prodId,
      sku: input.sku,
      barcodeSKU: input.sku,
      codigoActual: input.sku,
      name: input.name,
      category: input.category,
      size: input.size,
      color: input.color,
      ...(cleanMarca ? { marca: cleanMarca } : {}),
      price: input.price,
      stock: input.stock,
      active: true,
      createdByUid: actor.id,
    };

    try {
      const batch = writeBatch(db);
      batch.set(prodRef, {
        sku: input.sku,
        barcodeSKU: input.sku,
        codigoActual: input.sku,
        name: input.name,
        category: input.category,
        size: input.size,
        color: input.color,
        marca: cleanMarca,
        price: input.price,
        stock: input.stock,
        active: true,
        createdByUid: actor.id,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId,
          branchName,
          actionType: 'ALTA_PRODUCTO',
          description: `Alta de nuevo producto "${input.name}" (Código de barras / SKU: ${input.sku}, Categoría: ${input.category}${cleanMarca ? `, Marca: ${cleanMarca}` : ''}, Talla: ${input.size}, Color: ${input.color}, Precio: ${formatCurrency(input.price)}).`,
        })
      );
      await batch.commit();
      return newProductRecord;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `products/${prodId}`);
    }
  },

  async updateProduct(productId, input, actor, branchId, branchName) {
    const cleanMarca = truncateStr(input.marca || '', FIELD_LIMITS.BRAND_MAX);
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'products', productId), {
        sku: input.sku,
        barcodeSKU: input.sku,
        codigoActual: input.sku,
        name: input.name,
        category: input.category,
        size: input.size,
        color: input.color,
        marca: cleanMarca,
        price: input.price,
        stock: input.stock,
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId,
          branchName,
          actionType: 'ALTA_PRODUCTO',
          description: `Actualización de producto "${input.name}" (Código de barras / SKU: ${input.sku}${cleanMarca ? `, Marca: ${cleanMarca}` : ''}, Precio: ${formatCurrency(input.price)}).`,
        })
      );
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `products/${productId}`);
    }
  },

  async deleteProduct(productId) {
    try {
      await updateDoc(doc(db, 'products', productId), {
        active: false,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `products/${productId}`);
    }
  },

  async setProductActive(productId, active, actor, branchId, branchName) {
    const prodRef = doc(db, 'products', productId);
    try {
      const snap = await getDoc(prodRef);
      const data = snap.exists() ? (snap.data() as Partial<Product>) : null;
      const batch = writeBatch(db);
      batch.update(prodRef, {
        active,
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId,
          branchName,
          actionType: active ? 'REACTIVACION_PRODUCTO' : 'ARCHIVO_PRODUCTO',
          description: active
            ? `Producto reactivado en catálogo: "${data?.name || productId}" (SKU: ${data?.sku || '—'}).`
            : `Producto archivado / descontinuado (soft-delete): "${data?.name || productId}" (SKU: ${data?.sku || '—'}).`,
        })
      );
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `products/${productId}`);
    }
  },

  async adjustStock(input, actor) {
    const prodRef = doc(db, 'products', input.productId);
    const logRef = doc(db, 'audit_logs', generateId('log'));
    const isDiscard = input.mode === 'discard';
    const cleanReason = (input.reason || '').trim();

    let previousStock = 0;
    let nextStock = 0;

    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(prodRef);
        if (!snap.exists()) {
          throw new Error('El producto ya no existe en el catálogo.');
        }

        const data = snap.data() as Product;
        previousStock = data.stock?.[input.branchId] ?? 0;

        if (isDiscard && input.quantity > previousStock) {
          throw new Error(
            `No puedes descartar ${input.quantity} unidades; solo hay ${previousStock} disponibles en ${input.branchName}.`
          );
        }

        nextStock = isDiscard ? previousStock - input.quantity : previousStock + input.quantity;
        const updatedStock: StockMap = {
          ...data.stock,
          [input.branchId]: nextStock,
        };

        tx.update(prodRef, {
          stock: updatedStock,
          updatedAt: serverTimestamp(),
        });

        const noteSuffix = cleanReason ? ` Motivo: ${cleanReason}.` : '';
        tx.set(
          logRef,
          buildFirestoreAuditDoc({
            userUid: actor.id,
            userName: actor.nombreCompleto,
            userUsuario: actor.usuario,
            branchId: input.branchId,
            branchName: input.branchName,
            actionType: isDiscard ? 'DESCARTE_STOCK' : 'ENTRADA_STOCK',
            description: isDiscard
              ? `Descarte de ${input.quantity} u. de "${data.name}" (SKU ${data.sku}) en ${input.branchName}. Stock: ${previousStock} -> ${nextStock}.${noteSuffix}`
              : `Entrada de ${input.quantity} u. de "${data.name}" (SKU ${data.sku}) en ${input.branchName}. Stock: ${previousStock} -> ${nextStock}.${noteSuffix}`,
          })
        );
      });

      return { previousStock, nextStock };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('No puedes descartar') || msg.includes('ya no existe')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.UPDATE, `products/${input.productId}`);
    }
  },

  async bulkImportExcel(input, actor, onProgress) {
    const BATCH_CHUNK_SIZE = 250;
    const totalItems = input.items.length;
    const totalBatches = Math.max(1, Math.ceil(totalItems / BATCH_CHUNK_SIZE));

    try {
      const mergedCategories = [...input.existingCategories, ...input.categoriesToAdd].slice(
        0,
        50
      );
      if (input.categoriesToAdd.length > 0) {
        const catBatch = writeBatch(db);
        catBatch.set(doc(db, 'settings', 'categories'), {
          items: mergedCategories,
          updatedAt: serverTimestamp(),
          updatedByUid: actor.id,
        });
        await catBatch.commit();
      }

      const existingSnap = await getDocs(query(collection(db, 'products'), limit(5000)));
      const existingBySku = new Map<string, Product>();
      for (const d of existingSnap.docs) {
        const prod = { id: d.id, ...(d.data() as Omit<Product, 'id'>) };
        if (prod.sku) existingBySku.set(prod.sku.trim().toLowerCase(), prod);
        if (prod.barcodeSKU) existingBySku.set(prod.barcodeSKU.trim().toLowerCase(), prod);
      }

      let processedCount = 0;
      let insertedCount = 0;
      let updatedCount = 0;
      const createdProducts: Product[] = [];
      const updatedProducts: Product[] = [];

      for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
        const start = batchIdx * BATCH_CHUNK_SIZE;
        const chunk = input.items.slice(start, start + BATCH_CHUNK_SIZE);

        onProgress?.({
          done: processedCount,
          total: totalItems,
          currentBatch: batchIdx + 1,
          totalBatches,
        });

        const batch = writeBatch(db);

        for (const item of chunk) {
          const cleanSku = (item.barcodeSKU || item.sku || '').trim();
          if (!cleanSku) continue;
          const existingProd = existingBySku.get(cleanSku.toLowerCase());

          if (existingProd) {
            const nextStock: StockMap = { ...(existingProd.stock || {}) };
            let incomingTotal = 0;
            for (const [bId, rawQty] of Object.entries(item.stock || {})) {
              const q = Math.max(0, Math.floor(Number(rawQty) || 0));
              if (q > 0) {
                nextStock[bId] = (nextStock[bId] || 0) + q;
                incomingTotal += q;
              }
            }
            const nextActive = incomingTotal > 0 ? true : existingProd.active !== false;
            batch.update(doc(db, 'products', existingProd.id), {
              stock: nextStock,
              active: nextActive,
              updatedAt: serverTimestamp(),
            });
            const updatedRec: Product = {
              ...existingProd,
              stock: nextStock,
              active: nextActive,
            };
            existingBySku.set(cleanSku.toLowerCase(), updatedRec);
            updatedCount += 1;
            updatedProducts.push(updatedRec);
            continue;
          }

          const prodId = generateId('prod');
          const prodRef = doc(db, 'products', prodId);

          const payload: Record<string, unknown> = {
            sku: cleanSku,
            barcodeSKU: cleanSku,
            name: item.name,
            category: item.category,
            size: item.size,
            color: item.color,
            price: item.price,
            stock: item.stock,
            active: true,
            createdByUid: actor.id,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };

          if (item.codigoModelo) payload.codigoModelo = item.codigoModelo;
          if (item.codigoActual) payload.codigoActual = item.codigoActual;
          if (item.marca) payload.marca = item.marca;
          if (item.especificaciones) payload.especificaciones = item.especificaciones;
          if (item.estatusOriginal) payload.estatusOriginal = item.estatusOriginal;
          if (item.costoReferencia !== undefined) {
            payload.costoReferencia = item.costoReferencia;
          }

          batch.set(prodRef, payload);
          const createdRec: Product = {
            id: prodId,
            sku: cleanSku,
            barcodeSKU: cleanSku,
            name: item.name,
            category: item.category,
            size: item.size,
            color: item.color,
            price: item.price,
            stock: item.stock,
            active: true,
            createdByUid: actor.id,
            codigoModelo: item.codigoModelo,
            codigoActual: item.codigoActual,
            marca: item.marca,
            especificaciones: item.especificaciones,
            estatusOriginal: item.estatusOriginal,
            costoReferencia: item.costoReferencia,
          };
          existingBySku.set(cleanSku.toLowerCase(), createdRec);
          insertedCount += 1;
          createdProducts.push(createdRec);
        }

        const shouldSkipLog =
          input.skipAuditLog !== undefined ? input.skipAuditLog : batchIdx < totalBatches - 1;
        if (!shouldSkipLog) {
          batch.set(
            doc(db, 'audit_logs', generateId('log')),
            buildFirestoreAuditDoc({
              userUid: actor.id,
              userName: actor.nombreCompleto,
              userUsuario: actor.usuario,
              branchId: input.primaryBranchId,
              branchName: input.primaryBranchName,
              actionType: 'IMPORTACION_EXCEL',
              description: truncateStr(input.summaryText, FIELD_LIMITS.AUDIT_DESC_MAX),
            })
          );
        }

        await batch.commit();
        processedCount += chunk.length;

        onProgress?.({
          done: processedCount,
          total: totalItems,
          currentBatch: batchIdx + 1,
          totalBatches,
        });
      }

      const result: BulkExcelImportResult = {
        insertedCount,
        updatedCount,
        categoriesAdded: input.categoriesToAdd,
        createdProducts,
        updatedProducts,
      };
      return result;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'products');
    }
  },

  async clearAllProducts(actor, onProgress) {
    let totalDeleted = 0;
    try {
      while (true) {
        const snap = await getDocs(query(collection(db, 'products'), limit(400)));
        if (snap.empty) break;

        const batch = writeBatch(db);
        for (const d of snap.docs) {
          batch.delete(d.ref);
        }
        await batch.commit();

        totalDeleted += snap.size;
        onProgress?.(totalDeleted);
      }

      if (totalDeleted > 0) {
        await logService.recordAuditLog({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: 'all',
          branchName: 'Todas las sucursales',
          actionType: 'VACIADO_INVENTARIO',
          description: `Vaciado total temporal de inventario ejecutado: ${totalDeleted} producto(s) eliminado(s) de Cloud Firestore.`,
        });
      }

      return totalDeleted;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, 'products');
    }
  },

  async updateCategories({ items, auditDescription, renamed, affectedProductIds }, actor) {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'settings', 'categories'), {
        items,
        updatedAt: serverTimestamp(),
        updatedByUid: actor.id,
      });

      if (renamed && renamed.from !== renamed.to && affectedProductIds?.length) {
        for (const pid of affectedProductIds.slice(0, 450)) {
          batch.update(doc(db, 'products', pid), {
            category: renamed.to,
            updatedAt: serverTimestamp(),
          });
        }
      }

      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: 'all',
          branchName: 'Todas las sucursales',
          actionType: 'CONFIGURACION_CATEGORIAS',
          description: auditDescription,
        })
      );

      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/categories');
    }
  },

  async updateBranches({ items, auditDescription }, actor) {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'settings', 'branches'), {
        items,
        updatedAt: serverTimestamp(),
        updatedByUid: actor.id,
      });

      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: 'all',
          branchName: 'Todas las sucursales',
          actionType: 'CONFIGURACION_SUCURSALES',
          description: auditDescription,
        })
      );

      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/branches');
    }
  },

  subscribeInventoryAudits({ branchId, limitCount = 100 }, onData, onError) {
    const auditsRef = collection(db, 'inventory_audits');
    const q = branchId
      ? query(auditsRef, where('branchId', '==', branchId), limit(limitCount))
      : query(auditsRef, orderBy('createdAt', 'desc'), limit(limitCount));

    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<InventoryAudit, 'id'>) }) as InventoryAudit)
          .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        onData(list);
      },
      (error) => {
        if (onError) {
          onError(error);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'inventory_audits');
      }
    );
  },

  async getInventoryAuditById(auditId) {
    try {
      const snap = await getDoc(doc(db, 'inventory_audits', auditId));
      if (!snap.exists()) return null;
      return { id: snap.id, ...(snap.data() as Omit<InventoryAudit, 'id'>) } as InventoryAudit;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `inventory_audits/${auditId}`);
    }
  },

  async createInventoryAudit(input, actor) {
    if (!input.items || input.items.length === 0) {
      throw new Error('Debes incluir al menos 1 producto en la auditoría.');
    }
    if (input.items.length > 2500) {
      throw new Error(
        'La auditoría supera el límite de 2,500 artículos por acta. Filtra por categoría o marca para auditar por secciones.'
      );
    }

    const auditId = generateId('aud');
    const auditRef = doc(db, 'inventory_audits', auditId);
    const counterId = `audit_${input.branchId}`;
    const counterRef = doc(db, 'counters', counterId);
    const logRef = doc(db, 'audit_logs', generateId('log'));
    const shouldAdjust = Boolean(input.appliedAdjustment);
    const cleanNotes = truncateStr((input.notes || '').trim(), 500);
    const cleanCategoryFilter = truncateStr((input.categoryFilter || 'Todas').trim() || 'Todas', 64);
    const cleanBrandFilter = truncateStr((input.brandFilter || 'Todas').trim() || 'Todas', 64);

    let createdAudit: InventoryAudit | null = null;

    try {
      // Read product documents once to validate authoritative system quantities when needed
      const uniqueProductIds = Array.from(new Set(input.items.map((it) => it.productId)));
      const productSnapsMap = new Map<string, Product>();

      if (uniqueProductIds.length <= 400 && !shouldAdjust) {
        // Light validation read via collection or individual docs when small
        const allSnap = await getDocs(query(collection(db, 'products'), limit(5000)));
        for (const d of allSnap.docs) {
          productSnapsMap.set(d.id, { id: d.id, ...(d.data() as Omit<Product, 'id'>) });
        }
      } else {
        const allSnap = await getDocs(query(collection(db, 'products'), limit(5000)));
        for (const d of allSnap.docs) {
          productSnapsMap.set(d.id, { id: d.id, ...(d.data() as Omit<Product, 'id'>) });
        }
      }

      const normalizedItems: InventoryAuditItem[] = [];
      let totalSystemUnits = 0;
      let totalCountedUnits = 0;
      let discrepancyCount = 0;
      const itemsToAdjust: Array<{ productId: string; nextStock: StockMap }> = [];

      for (const rawItem of input.items) {
        const prod = productSnapsMap.get(rawItem.productId);
        if (!prod) continue;
        const systemQty = Math.max(0, Math.floor(Number(prod.stock?.[input.branchId]) || 0));
        const countedQty = Math.max(0, Math.floor(Number(rawItem.countedQty) || 0));
        const difference = countedQty - systemQty;

        totalSystemUnits += systemQty;
        totalCountedUnits += countedQty;
        if (difference !== 0) {
          discrepancyCount += 1;
          if (shouldAdjust) {
            itemsToAdjust.push({
              productId: prod.id,
              nextStock: {
                ...(prod.stock || {}),
                [input.branchId]: countedQty,
              },
            });
          }
        }

        normalizedItems.push({
          productId: prod.id,
          sku: truncateStr((prod.sku || 'SIN-SKU').trim() || 'SIN-SKU', 64),
          name: truncateStr((prod.name || 'Producto').trim() || 'Producto', 140),
          category: truncateStr((prod.category || '').trim(), 64),
          brand: truncateStr((prod.marca || '').trim(), 64),
          size: truncateStr((prod.size || '').trim(), 32),
          color: truncateStr((prod.color || '').trim(), 48),
          systemQty,
          countedQty,
          difference,
        });
      }

      if (normalizedItems.length === 0) {
        throw new Error('Ninguno de los productos de la auditoría existe en el catálogo.');
      }

      // If more than 450 distinct products need stock updates, update them in writeBatch chunks first
      // to stay well under Firestore's 500-operation transaction cap.
      const useSeparateStockBatches = shouldAdjust && itemsToAdjust.length > 450;
      if (useSeparateStockBatches) {
        for (let i = 0; i < itemsToAdjust.length; i += 400) {
          const chunk = itemsToAdjust.slice(i, i + 400);
          const batch = writeBatch(db);
          for (const adj of chunk) {
            batch.update(doc(db, 'products', adj.productId), {
              stock: adj.nextStock,
              updatedAt: serverTimestamp(),
            });
          }
          await batch.commit();
        }
      }

      await runTransaction(db, async (tx) => {
        const adjRefs = !useSeparateStockBatches
          ? itemsToAdjust.map((adj) => doc(db, 'products', adj.productId))
          : [];
        const [counterSnap, ...adjSnaps] = await Promise.all([
          tx.get(counterRef),
          ...adjRefs.map((r) => tx.get(r)),
        ]);

        const currentSeq = counterSnap.exists()
          ? Number(counterSnap.data()?.lastSequence) || 0
          : 0;
        const nextSequence = currentSeq + 1;
        const assignedFolio = formatInventoryAuditFolio(input.branchId, nextSequence);

        if (counterSnap.exists()) {
          tx.update(counterRef, {
            branchId: counterId,
            lastSequence: nextSequence,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(counterRef, {
            branchId: counterId,
            lastSequence: 1,
            updatedAt: serverTimestamp(),
          });
        }

        if (!useSeparateStockBatches) {
          for (let i = 0; i < itemsToAdjust.length; i++) {
            const adj = itemsToAdjust[i];
            const pSnap = adjSnaps[i];
            if (!pSnap.exists()) continue;
            const freshData = pSnap.data() as Product;
            const targetItem = normalizedItems.find((it) => it.productId === adj.productId);
            if (!targetItem) continue;
            tx.update(adjRefs[i], {
              stock: {
                ...(freshData.stock || {}),
                [input.branchId]: targetItem.countedQty,
              },
              updatedAt: serverTimestamp(),
            });
          }
        }

        const auditPayload: Omit<InventoryAudit, 'id' | 'createdAt'> & {
          id: string;
          createdAt: ReturnType<typeof serverTimestamp>;
        } = {
          id: auditId,
          folio: assignedFolio,
          branchId: input.branchId,
          branchName: truncateStr(input.branchName, FIELD_LIMITS.BRANCH_NAME_MAX),
          categoryFilter: cleanCategoryFilter,
          brandFilter: cleanBrandFilter,
          auditedByUid: actor.id,
          auditedByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
          auditedByUsuario: truncateStr(normalizeUsername(actor.usuario || 'usuario'), FIELD_LIMITS.USERNAME_MAX),
          totalProducts: normalizedItems.length,
          totalSystemUnits,
          totalCountedUnits,
          discrepancyCount,
          appliedAdjustment: shouldAdjust,
          notes: cleanNotes,
          items: normalizedItems,
          createdAt: serverTimestamp(),
        };

        tx.set(auditRef, auditPayload);

        const actionLabel = shouldAdjust
          ? 'Auditoría con ajuste de inventario'
          : 'Auditoría de solo registro';
        tx.set(
          logRef,
          buildFirestoreAuditDoc({
            userUid: actor.id,
            userName: actor.nombreCompleto,
            userUsuario: actor.usuario,
            branchId: input.branchId,
            branchName: input.branchName,
            actionType: 'AUDITORIA_INVENTARIO',
            description: `${actionLabel} ${assignedFolio} en ${input.branchName}: ${normalizedItems.length} SKU(s), sist: ${totalSystemUnits} u., conteo: ${totalCountedUnits} u., discrepancias: ${discrepancyCount}.${cleanNotes ? ` Nota: ${cleanNotes}` : ''}`,
          })
        );

        createdAudit = {
          ...auditPayload,
          createdAt: new Date(),
        };
      });

      if (!createdAudit) {
        throw new Error('No se pudo registrar la auditoría de inventario.');
      }
      return createdAudit;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('auditoría') || msg.includes('2,500') || msg.includes('al menos 1')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `inventory_audits/${auditId}`);
    }
  },
};

const salesService: ISalesService = {
  subscribeSales({ branchId, customerId, limitCount = 250 }, onData, onError) {
    const q = customerId
      ? query(
          collection(db, 'sales'),
          where('customerId', '==', customerId),
          limit(limitCount)
        )
      : branchId
        ? query(
            collection(db, 'sales'),
            where('branchId', '==', branchId),
            limit(limitCount)
          )
        : query(collection(db, 'sales'), orderBy('createdAt', 'desc'), limit(limitCount));

    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Sale, 'id'>) }) as Sale)
          .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        onData(list);
      },
      (error) => {
        if (onError) {
          onError(error);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'sales');
      }
    );
  },

  async createSale(input, actor) {
    const saleId = generateId('sale');
    const saleRef = doc(db, 'sales', saleId);
    const counterRef = doc(db, 'counters', input.branchId);
    const logRef = doc(db, 'audit_logs', generateId('log'));
    let createdSaleData: (Sale & { issuedLocallyAt?: Date }) | null = null;

    try {
      await runTransaction(db, async (tx) => {
        const prodRefs = input.items.map((line) => doc(db, 'products', line.productId));
        const [counterSnap, ...prodSnaps] = await Promise.all([
          tx.get(counterRef),
          ...prodRefs.map((r) => tx.get(r)),
        ]);

        const currentSeq = counterSnap.exists()
          ? Number(counterSnap.data()?.lastSequence) || 0
          : 0;
        const nextSequence = currentSeq + 1;
        const assignedFolio = formatConsecutiveFolio(input.branchId, nextSequence);

        const validatedItems: SaleItem[] = [];
        const stockUpdates: { ref: (typeof prodRefs)[number]; stock: StockMap }[] = [];

        for (let i = 0; i < input.items.length; i++) {
          const line = input.items[i];
          const snap = prodSnaps[i];
          if (!snap.exists()) {
            throw new Error(`El producto "${line.productName}" ya no existe en el catálogo.`);
          }

          const freshData = snap.data() as Product;
          const currentQty = freshData.stock?.[input.branchId] ?? 0;

          if (currentQty < line.quantity) {
            throw new Error(
              `Stock insuficiente para "${freshData.name}" en ${input.branchName}. Disponible: ${currentQty}, solicitado: ${line.quantity}.`
            );
          }

          const nextStock: StockMap = {
            ...freshData.stock,
            [input.branchId]: currentQty - line.quantity,
          };

          stockUpdates.push({ ref: prodRefs[i], stock: nextStock });

          const isPromo = Boolean(line.isPromo);
          const originalPrice = Math.max(0, Number(Number(freshData.price || 0).toFixed(2)));
          const unitPrice = isPromo ? 0 : originalPrice;
          const lineTotal = isPromo ? 0 : Number((unitPrice * line.quantity).toFixed(2));

          validatedItems.push({
            productId: line.productId,
            sku: freshData.sku,
            name: freshData.name,
            size: freshData.size,
            color: freshData.color,
            unitPrice,
            originalPrice,
            isPromo,
            ...(line.promotionId
              ? { promotionId: truncateStr(line.promotionId, 128) }
              : {}),
            quantity: line.quantity,
            lineTotal,
          });
        }

        const serverSubtotal = Number(
          validatedItems.reduce((sum, it) => sum + it.lineTotal, 0).toFixed(2)
        );
        const rawDiscountValue = Math.max(0, Number(input.discountValue || 0));
        let serverDiscountAmount = 0;
        if (serverSubtotal > 0) {
          if (input.discountType === 'percent') {
            serverDiscountAmount = Number(
              ((serverSubtotal * Math.min(100, rawDiscountValue)) / 100).toFixed(2)
            );
          } else if (input.discountType === 'fixed') {
            serverDiscountAmount = Number(Math.min(serverSubtotal, rawDiscountValue).toFixed(2));
          }
        }
        const totalNum = Math.max(0, Number((serverSubtotal - serverDiscountAmount).toFixed(2)));

        if (counterSnap.exists()) {
          tx.update(counterRef, {
            branchId: input.branchId,
            lastSequence: nextSequence,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(counterRef, {
            branchId: input.branchId,
            lastSequence: 1,
            updatedAt: serverTimestamp(),
          });
        }

        for (const upd of stockUpdates) {
          tx.update(upd.ref, {
            stock: upd.stock,
            updatedAt: serverTimestamp(),
          });
        }

        let cashAmount = 0;
        let cardAmount = 0;
        let transferAmount = 0;
        let finalCashReceived = totalNum;
        let finalChangeGiven = 0;
        let finalCardRef = '';
        let finalTransferRef = '';

        if (input.paymentMethod === 'Efectivo') {
          cashAmount = totalNum;
          finalCashReceived = Number(Number(input.cashReceived || 0).toFixed(2));
          if (finalCashReceived + 0.001 < totalNum) {
            throw new Error('El efectivo recibido es menor al total a cobrar.');
          }
          finalChangeGiven = Number(Math.max(0, finalCashReceived - totalNum).toFixed(2));
        } else if (input.paymentMethod === 'Tarjeta') {
          cardAmount = totalNum;
          finalCardRef = truncateStr(input.cardReference || '', FIELD_LIMITS.CARD_REF_MAX);
        } else if (input.paymentMethod === 'Transferencia') {
          transferAmount = totalNum;
          finalTransferRef = truncateStr(input.transferReference || '', FIELD_LIMITS.CARD_REF_MAX);
        } else {
          const rawCard = Math.max(0, Number(Number(input.cardAmount || 0).toFixed(2)));
          const rawTransfer = Math.max(0, Number(Number(input.transferAmount || 0).toFixed(2)));
          const rawCash = Math.max(0, Number(Number(input.cashAmount || 0).toFixed(2)));
          if (rawCard + rawTransfer - 0.001 > totalNum) {
            throw new Error(
              'La suma de tarjeta y transferencia no puede exceder el total de la venta.'
            );
          }
          if (rawCash + rawCard + rawTransfer + 0.001 < totalNum) {
            throw new Error(
              'La suma de los métodos de pago mixtos debe cubrir el total de la venta.'
            );
          }
          cardAmount = rawCard;
          transferAmount = rawTransfer;
          cashAmount = Number(Math.max(0, totalNum - rawCard - rawTransfer).toFixed(2));
          const cashHanded = Number(Number(input.cashReceived || 0).toFixed(2));
          finalCashReceived =
            cashAmount > 0 ? Math.max(cashAmount, cashHanded > 0 ? cashHanded : rawCash) : 0;
          finalChangeGiven =
            cashAmount > 0 ? Number(Math.max(0, finalCashReceived - cashAmount).toFixed(2)) : 0;
          finalCardRef =
            cardAmount > 0 ? truncateStr(input.cardReference || '', FIELD_LIMITS.CARD_REF_MAX) : '';
          finalTransferRef =
            transferAmount > 0
              ? truncateStr(input.transferReference || '', FIELD_LIMITS.CARD_REF_MAX)
              : '';
        }

        const salePayload: Omit<Sale, 'id' | 'createdAt'> & {
          createdAt: ReturnType<typeof serverTimestamp>;
        } = {
          folio: assignedFolio,
          branchId: input.branchId,
          branchName: truncateStr(input.branchName, FIELD_LIMITS.BRANCH_NAME_MAX),
          sellerUid: actor.id,
          sellerName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
          sellerUsuario: truncateStr(actor.usuario, FIELD_LIMITS.USERNAME_MAX),
          items: validatedItems,
          subtotal: serverSubtotal,
          discountType: input.discountType,
          discountValue: input.discountType === 'none' ? 0 : rawDiscountValue,
          discountAmount: serverDiscountAmount,
          total: totalNum,
          paymentMethod: input.paymentMethod,
          cashAmount,
          cardAmount,
          transferAmount,
          cashReceived: finalCashReceived,
          changeGiven: finalChangeGiven,
          cardReference: finalCardRef,
          transferReference: finalTransferRef,
          status: 'completada',
          ...(input.customer
            ? {
                customerId: input.customer.id,
                customerName: truncateStr(
                  input.customer.nombreCompleto,
                  FIELD_LIMITS.DISPLAY_NAME_MAX
                ),
              }
            : {}),
          createdAt: serverTimestamp(),
        };

        tx.set(saleRef, salePayload);

        const totalUnits = validatedItems.reduce((sum, it) => sum + it.quantity, 0);
        const promoUnits = validatedItems.reduce(
          (sum, it) => sum + (it.isPromo ? it.quantity : 0),
          0
        );
        const promoNote = promoUnits > 0 ? `, ${promoUnits} u. regalo/promo ($0.00)` : '';
        const refDetail =
          input.paymentMethod === 'Mixto'
            ? `Efec: ${formatCurrency(cashAmount)}, Tarj: ${formatCurrency(cardAmount)}, Transf: ${formatCurrency(transferAmount)}`
            : finalCardRef || finalTransferRef;
        tx.set(
          logRef,
          buildFirestoreAuditDoc({
            userUid: actor.id,
            userName: actor.nombreCompleto,
            userUsuario: actor.usuario,
            branchId: input.branchId,
            branchName: input.branchName,
            actionType: 'VENTA_REALIZADA',
            description: `Ticket folio ${assignedFolio} emitido por ${formatCurrency(totalNum)} (${totalUnits} u.${promoNote}, pago: ${input.paymentMethod}${refDetail ? `, ${refDetail}` : ''}${input.customer ? `, cliente: ${input.customer.nombreCompleto}` : ''}) en ${input.branchName}.`,
          })
        );

        createdSaleData = {
          id: saleId,
          ...salePayload,
          createdAt: undefined,
          issuedLocallyAt: new Date(),
        };
      });

      if (!createdSaleData) {
        throw new Error('No se pudo generar el ticket de venta.');
      }
      return createdSaleData;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('Stock insuficiente') ||
        msg.includes('ya no existe') ||
        msg.includes('pago') ||
        msg.includes('efectivo')
      ) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `sales/${saleId}`);
    }
  },

  async cancelSale({ sale, reason }, actor) {
    const saleRef = doc(db, 'sales', sale.id);
    const logRef = doc(db, 'audit_logs', generateId('log'));

    const qtyByProduct = new Map<string, number>();
    for (const item of sale.items) {
      qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.quantity);
    }
    const uniqueProductIds = Array.from(qtyByProduct.keys());

    try {
      await runTransaction(db, async (tx) => {
        const prodRefs = uniqueProductIds.map((pid) => doc(db, 'products', pid));
        const [saleSnap, ...prodSnaps] = await Promise.all([
          tx.get(saleRef),
          ...prodRefs.map((r) => tx.get(r)),
        ]);

        if (!saleSnap.exists()) {
          throw new Error('El ticket seleccionado ya no existe.');
        }
        const currentSale = saleSnap.data() as Sale;
        if (currentSale.status === 'cancelada') {
          throw new Error('Esta venta ya fue cancelada previamente.');
        }
        if (currentSale.status === 'devuelta' || currentSale.status === 'devuelta_parcial') {
          throw new Error(
            'No se puede cancelar una venta que ya tiene devoluciones registradas.'
          );
        }

        for (let i = 0; i < uniqueProductIds.length; i++) {
          const pSnap = prodSnaps[i];
          if (!pSnap.exists()) continue;
          const pData = pSnap.data() as Product;
          const qtyToRestore = qtyByProduct.get(uniqueProductIds[i]) ?? 0;
          if (qtyToRestore <= 0) continue;
          const currentQty = pData.stock?.[currentSale.branchId] ?? 0;
          const nextStock: StockMap = {
            ...pData.stock,
            [currentSale.branchId]: currentQty + qtyToRestore,
          };
          tx.update(prodRefs[i], {
            stock: nextStock,
            updatedAt: serverTimestamp(),
          });
        }

        tx.update(saleRef, {
          status: 'cancelada',
          cancelledAt: serverTimestamp(),
          cancelledByUid: actor.id,
          cancelledByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
          cancellationReason: reason,
          updatedAt: serverTimestamp(),
        });

        const totalUnits = sale.items.reduce((sum, it) => sum + it.quantity, 0);
        tx.set(
          logRef,
          buildFirestoreAuditDoc({
            userUid: actor.id,
            userName: actor.nombreCompleto,
            userUsuario: actor.usuario,
            branchId: currentSale.branchId,
            branchName: currentSale.branchName,
            actionType: 'VENTA_CANCELADA',
            description: `Venta folio ${currentSale.folio} cancelada (${formatCurrency(currentSale.total)}, ${totalUnits} u. devueltas a ${currentSale.branchName}). Motivo: ${reason}`,
          })
        );
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('ya fue cancelada') ||
        msg.includes('ya no existe') ||
        msg.includes('devoluciones')
      ) {
        throw err;
      }
      handleFirestoreError(err, OperationType.UPDATE, `sales/${sale.id}`);
    }
  },

  subscribeSaleReturns({ branchId, saleId, limitCount = 250 }, onData, onError) {
    const returnsRef = collection(db, 'sale_returns');
    const q = saleId
      ? query(returnsRef, where('saleId', '==', saleId), limit(limitCount))
      : branchId
        ? query(returnsRef, where('branchId', '==', branchId), limit(limitCount))
        : query(returnsRef, orderBy('createdAt', 'desc'), limit(limitCount));

    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<SaleReturn, 'id'>) }))
          .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        onData(list);
      },
      (error) => {
        if (onError) {
          onError(error);
          return;
        }
        handleFirestoreError(error, OperationType.LIST, 'sale_returns');
      }
    );
  },

  async createSaleReturn(input, actor) {
    const cleanReason = truncateStr(input.reason, FIELD_LIMITS.RETURN_REASON_MAX);
    if (!cleanReason) {
      throw new Error('El motivo de la devolución es obligatorio.');
    }

    const returnId = generateId('dev');
    const returnRef = doc(db, 'sale_returns', returnId);
    const saleRef = doc(db, 'sales', input.sale.id);
    const counterId = `return_${input.sale.branchId}`;
    const counterRef = doc(db, 'counters', counterId);
    const logRef = doc(db, 'audit_logs', generateId('log'));

    let createdReturnData: (SaleReturn & { issuedLocallyAt?: Date }) | null = null;

    try {
      const priorSnap = await getDocs(
        query(collection(db, 'sale_returns'), where('saleId', '==', input.sale.id), limit(200))
      );
      const priorReturns = priorSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<SaleReturn, 'id'>),
      }));

      await runTransaction(db, async (tx) => {
        const uniqueProductIds = Array.from(
          new Set(input.items.map((it) => it.productId).filter(Boolean))
        );
        const prodRefs = uniqueProductIds.map((pid) => doc(db, 'products', pid));
        const [saleSnap, counterSnap, ...prodSnaps] = await Promise.all([
          tx.get(saleRef),
          tx.get(counterRef),
          ...prodRefs.map((r) => tx.get(r)),
        ]);

        if (!saleSnap.exists()) {
          throw new Error('La venta seleccionada ya no existe.');
        }
        const currentSale = saleSnap.data() as Sale;
        if (currentSale.status === 'cancelada') {
          throw new Error('No se puede devolver una venta cancelada.');
        }
        if (currentSale.status === 'devuelta') {
          throw new Error('Esta venta ya fue devuelta en su totalidad.');
        }

        const returnedByIndex = new Map<number, number>();
        for (let i = 0; i < currentSale.items.length; i++) {
          returnedByIndex.set(i, 0);
        }
        for (const prior of priorReturns) {
          for (const ri of prior.items || []) {
            let idx = -1;
            if (
              typeof ri.itemIndex === 'number' &&
              ri.itemIndex >= 0 &&
              ri.itemIndex < currentSale.items.length
            ) {
              idx = ri.itemIndex;
            } else {
              idx = currentSale.items.findIndex((si) => si.productId === ri.productId);
            }
            if (idx >= 0) {
              returnedByIndex.set(idx, (returnedByIndex.get(idx) || 0) + (Number(ri.quantity) || 0));
            }
          }
        }

        const discountRatio =
          Number(currentSale.discountAmount || 0) > 0 && Number(currentSale.subtotal || 0) > 0
            ? Number(currentSale.total || 0) / Number(currentSale.subtotal || 0)
            : 1;

        const requestedByIndex = new Map<number, number>();
        for (const reqItem of input.items) {
          const qty = Math.floor(Number(reqItem.quantity) || 0);
          if (qty <= 0) continue;
          const idx =
            typeof reqItem.itemIndex === 'number' &&
            reqItem.itemIndex >= 0 &&
            reqItem.itemIndex < currentSale.items.length
              ? reqItem.itemIndex
              : currentSale.items.findIndex((si) => si.productId === reqItem.productId);
          if (idx < 0) {
            throw new Error('Uno de los artículos seleccionados no pertenece a la venta.');
          }
          requestedByIndex.set(idx, (requestedByIndex.get(idx) || 0) + qty);
        }

        if (requestedByIndex.size === 0) {
          throw new Error('Debes indicar al menos 1 unidad para devolver.');
        }

        const validatedItems: SaleReturnItem[] = [];
        const restoreByProduct = new Map<string, number>();
        let rawRefundSum = 0;

        for (const [idx, qty] of requestedByIndex.entries()) {
          const si = currentSale.items[idx];
          const maxReturnable = Math.max(0, si.quantity - (returnedByIndex.get(idx) || 0));
          if (qty > maxReturnable) {
            throw new Error(
              `Cantidad inválida para "${si.name}": solo quedan ${maxReturnable} unidad(es) disponibles para devolución.`
            );
          }

          const effectiveUnitPrice = Number((si.unitPrice * discountRatio).toFixed(2));
          const lineTotal = Number((effectiveUnitPrice * qty).toFixed(2));
          rawRefundSum += lineTotal;

          validatedItems.push({
            itemIndex: idx,
            productId: si.productId,
            sku: si.sku,
            name: si.name,
            size: si.size,
            color: si.color,
            unitPrice: effectiveUnitPrice,
            quantity: qty,
            lineTotal,
          });

          if (si.productId) {
            restoreByProduct.set(si.productId, (restoreByProduct.get(si.productId) || 0) + qty);
          }
        }

        let allReturned = true;
        for (let i = 0; i < currentSale.items.length; i++) {
          const nextReturned = (returnedByIndex.get(i) || 0) + (requestedByIndex.get(i) || 0);
          if (nextReturned < currentSale.items[i].quantity) {
            allReturned = false;
            break;
          }
        }

        const alreadyRefunded = priorReturns.reduce(
          (sum, r) => sum + (Number(r.totalRefund) || 0),
          0
        );
        const priorRetained = priorReturns.reduce((sum, r) => {
          if (typeof r.retainedAmount === 'number' && Number.isFinite(r.retainedAmount)) {
            return sum + Math.max(0, r.retainedAmount);
          }
          if (typeof r.itemsSubtotal === 'number' && Number.isFinite(r.itemsSubtotal)) {
            return sum + Math.max(0, Number((r.itemsSubtotal - (Number(r.totalRefund) || 0)).toFixed(2)));
          }
          const rItemsSum = (r.items || []).reduce((s, it) => s + (Number(it.lineTotal) || 0), 0);
          const diff = Number((rItemsSum - (Number(r.totalRefund) || 0)).toFixed(2));
          return sum + (diff > 0.01 ? diff : 0);
        }, 0);
        const saleTotal = Number(currentSale.total || 0);
        const maxRemainingRefund = Number(Math.max(0, saleTotal - alreadyRefunded).toFixed(2));
        const netRemainingValue = Number(
          Math.max(0, saleTotal - alreadyRefunded - priorRetained).toFixed(2)
        );
        const rawSumRounded = Number(rawRefundSum.toFixed(2));
        const itemsSubtotal = allReturned
          ? Math.min(maxRemainingRefund, netRemainingValue > 0 ? netRemainingValue : rawSumRounded)
          : Math.min(maxRemainingRefund, rawSumRounded);

        if (itemsSubtotal <= 0) {
          throw new Error('El subtotal de los artículos a devolver debe ser mayor a $0.00.');
        }

        let totalRefund = itemsSubtotal;
        if (input.totalRefund !== undefined && input.totalRefund !== null) {
          const parsedRefund = Number(input.totalRefund);
          if (!Number.isFinite(parsedRefund)) {
            throw new Error('El monto a reembolsar es inválido.');
          }
          const roundedRefund = Number(parsedRefund.toFixed(2));
          if (roundedRefund <= 0) {
            throw new Error('El monto a reembolsar debe ser mayor a $0.00.');
          }
          if (roundedRefund > itemsSubtotal + 0.009) {
            throw new Error(
              `El monto a reembolsar (${formatCurrency(roundedRefund)}) no puede ser mayor al subtotal de los artículos devueltos (${formatCurrency(itemsSubtotal)}).`
            );
          }
          totalRefund = Math.min(itemsSubtotal, roundedRefund);
        }

        if (totalRefund <= 0) {
          throw new Error('El importe a reembolsar debe ser mayor a $0.00.');
        }
        const retainedAmount = Number(Math.max(0, itemsSubtotal - totalRefund).toFixed(2));

        const currentSeq = counterSnap.exists()
          ? Number(counterSnap.data()?.lastSequence) || 0
          : 0;
        const nextSequence = currentSeq + 1;
        const assignedFolio = formatSaleReturnFolio(currentSale.branchId, nextSequence);

        if (counterSnap.exists()) {
          tx.update(counterRef, {
            branchId: counterId,
            lastSequence: nextSequence,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(counterRef, {
            branchId: counterId,
            lastSequence: 1,
            updatedAt: serverTimestamp(),
          });
        }

        for (let i = 0; i < uniqueProductIds.length; i++) {
          const pid = uniqueProductIds[i];
          const pSnap = prodSnaps[i];
          const qtyToRestore = restoreByProduct.get(pid) || 0;
          if (!pSnap.exists() || qtyToRestore <= 0) continue;
          const pData = pSnap.data() as Product;
          const currentQty = pData.stock?.[currentSale.branchId] ?? 0;
          tx.update(prodRefs[i], {
            stock: {
              ...pData.stock,
              [currentSale.branchId]: currentQty + qtyToRestore,
            },
            updatedAt: serverTimestamp(),
          });
        }

        const nextStatus = allReturned ? 'devuelta' : 'devuelta_parcial';
        tx.update(saleRef, {
          status: nextStatus,
          updatedAt: serverTimestamp(),
        });

        const returnPayload: Omit<SaleReturn, 'id' | 'createdAt'> & {
          id: string;
          createdAt: ReturnType<typeof serverTimestamp>;
        } = {
          id: returnId,
          folio: assignedFolio,
          saleId: input.sale.id,
          saleFolio: currentSale.folio,
          branchId: currentSale.branchId,
          branchName: truncateStr(currentSale.branchName, FIELD_LIMITS.BRANCH_NAME_MAX),
          processedByUid: actor.id,
          processedByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
          processedByUsuario: truncateStr(actor.usuario, FIELD_LIMITS.USERNAME_MAX),
          refundMethod: input.refundMethod,
          itemsSubtotal,
          retainedAmount,
          totalRefund,
          reason: cleanReason,
          items: validatedItems,
          createdAt: serverTimestamp(),
        };

        tx.set(returnRef, returnPayload);

        const totalUnits = validatedItems.reduce((sum, it) => sum + it.quantity, 0);
        const retentionNote =
          retainedAmount > 0
            ? `, retención/penalización: ${formatCurrency(retainedAmount)} sobre ${formatCurrency(itemsSubtotal)}`
            : '';
        tx.set(
          logRef,
          buildFirestoreAuditDoc({
            userUid: actor.id,
            userName: actor.nombreCompleto,
            userUsuario: actor.usuario,
            branchId: currentSale.branchId,
            branchName: currentSale.branchName,
            actionType: 'DEVOLUCION_VENTA',
            description: `Devolución ${assignedFolio} sobre ticket ${currentSale.folio} por ${formatCurrency(totalRefund)} (${totalUnits} u. reintegradas a ${currentSale.branchName}, reembolso: ${input.refundMethod}${retentionNote}). Motivo: ${cleanReason}`,
          })
        );

        createdReturnData = {
          ...returnPayload,
          createdAt: undefined,
          issuedLocallyAt: new Date(),
        };
      });

      if (!createdReturnData) {
        throw new Error('No se pudo registrar la devolución.');
      }
      return createdReturnData;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('no existe') ||
        msg.includes('cancelada') ||
        msg.includes('totalidad') ||
        msg.includes('Cantidad inválida') ||
        msg.includes('reembolsar') ||
        msg.includes('indicar') ||
        msg.includes('pertenece')
      ) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `sale_returns/${returnId}`);
    }
  },

  subscribeCashShifts(branchId, onData, onError) {
    const q =
      branchId === 'all'
        ? query(collection(db, 'cash_registers'), limit(150))
        : query(
            collection(db, 'cash_registers'),
            where('branchId', '==', branchId),
            limit(100)
          );

    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CashRegisterShift, 'id'>),
          }))
          .sort((a, b) => (toMillis(b.openedAt) || Date.now()) - (toMillis(a.openedAt) || Date.now()));
        onData(list);
      },
      (err) => {
        if (onError) {
          onError(err);
          return;
        }
        handleFirestoreError(err, OperationType.LIST, 'cash_registers');
      }
    );
  },

  async openCashShift({ branchId, branchName, openingFund }, actor) {
    const shiftId = generateId('caja');
    const folio = formatCashShiftFolio(branchId);

    try {
      const batch = writeBatch(db);
      const shiftRef = doc(db, 'cash_registers', shiftId);
      const logRef = doc(db, 'audit_logs', generateId('log'));

      batch.set(shiftRef, {
        id: shiftId,
        folio,
        branchId,
        branchName: truncateStr(branchName, FIELD_LIMITS.BRANCH_NAME_MAX),
        status: 'open',
        openingFund,
        openedByUid: actor.id,
        openedByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
        openedByUsuario: truncateStr(actor.usuario, FIELD_LIMITS.USERNAME_MAX),
        openedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(
        logRef,
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId,
          branchName,
          actionType: 'APERTURA_CAJA',
          description: `Apertura de caja folio ${folio} en ${branchName} con fondo inicial de ${formatCurrency(openingFund)}.`,
        })
      );

      await batch.commit();
      return { shiftId, folio };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `cash_registers/${shiftId}`);
    }
  },

  async closeCashShift(input, actor) {
    const {
      shift,
      branchId,
      branchName,
      summary,
      countedCash,
      difference,
      observations,
      closureMode = 'self',
    } = input;
    const diffLabel =
      difference === 0
        ? 'Cuadre exacto ($0.00)'
        : difference > 0
          ? `Sobrante de ${formatCurrency(difference)}`
          : `Faltante de ${formatCurrency(Math.abs(difference))}`;
    const isOtherUser = Boolean(shift.openedByUid && shift.openedByUid !== actor.id);
    const modeNote =
      closureMode === 'handover'
        ? ` (cierre por relevo de turno realizado por ${actor.nombreCompleto} sobre turno de ${shift.openedByName})`
        : closureMode === 'admin' || isOtherUser
          ? ` (cierre administrativo ejecutado por ${actor.nombreCompleto} sobre turno de ${shift.openedByName})`
          : '';

    try {
      const batch = writeBatch(db);
      const shiftRef = doc(db, 'cash_registers', shift.id);
      const logRef = doc(db, 'audit_logs', generateId('log'));

      const closurePayload = {
        status: 'closed' as const,
        closedByUid: actor.id,
        closedByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
        closedByUsuario: truncateStr(actor.usuario, FIELD_LIMITS.USERNAME_MAX),
        closedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        directSalesCount: summary.directSalesCount,
        directSalesCash: summary.directSalesCash,
        directSalesCard: summary.directSalesCard,
        directSalesTransfer: summary.directSalesTransfer,
        directSalesTotal: summary.directSalesTotal,
        layawayPaymentsCount: summary.layawayPaymentsCount,
        layawayCash: summary.layawayCash,
        layawayCard: summary.layawayCard,
        layawayTransfer: summary.layawayTransfer,
        layawayTotal: summary.layawayTotal,
        returnsCount: summary.returnsCount,
        returnsCash: summary.returnsCash,
        returnsCard: summary.returnsCard,
        returnsTransfer: summary.returnsTransfer,
        returnsTotal: summary.returnsTotal,
        expectedCashTotal: summary.expectedCashTotal,
        totalCard: summary.totalCard,
        totalTransfer: summary.totalTransfer,
        grandTotalIncome: summary.grandTotalIncome,
        countedCash,
        difference,
        observations,
      };

      batch.update(shiftRef, closurePayload);

      batch.set(
        logRef,
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId,
          branchName,
          actionType: 'CIERRE_CAJA',
          description: `Cierre de caja ${shift.folio} en ${branchName}${modeNote}. Esperado efectivo: ${formatCurrency(summary.expectedCashTotal)}, Contado: ${formatCurrency(countedCash)}, Resultado: ${diffLabel}. Ingresos del turno: ${formatCurrency(summary.grandTotalIncome)}.`,
        })
      );

      await batch.commit();

      return {
        ...shift,
        ...closurePayload,
        closedAt: undefined,
        updatedAt: undefined,
        closedLocallyAt: new Date(),
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `cash_registers/${shift.id}`);
    }
  },
};

const layawayService: ILayawayService = {
  subscribeLayaways({ branchId, customerId, limitCount = 300 }, onData, onError) {
    const q = customerId
      ? query(
          collection(db, 'layaways'),
          where('customerId', '==', customerId),
          limit(limitCount)
        )
      : branchId
        ? query(
            collection(db, 'layaways'),
            where('branchId', '==', branchId),
            limit(limitCount)
          )
        : query(collection(db, 'layaways'), orderBy('createdAt', 'desc'), limit(limitCount));

    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Layaway, 'id'>) }))
          .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        onData(list);
      },
      (err) => {
        if (onError) {
          onError(err);
          return;
        }
        handleFirestoreError(err, OperationType.LIST, 'layaways');
      }
    );
  },

  subscribeLayawayPayments({ layawayId, branchId, limitCount = 100 }, onData, onError) {
    const q = layawayId
      ? query(
          collection(db, 'layaway_payments'),
          where('layawayId', '==', layawayId),
          limit(limitCount)
        )
      : branchId
        ? query(
            collection(db, 'layaway_payments'),
            where('branchId', '==', branchId),
            limit(limitCount)
          )
        : query(collection(db, 'layaway_payments'), limit(limitCount));

    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<LayawayPayment, 'id'>) }))
          .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
        onData(list);
      },
      (err) => {
        if (onError) {
          onError(err);
          return;
        }
        handleFirestoreError(err, OperationType.LIST, 'layaway_payments');
      }
    );
  },

  async createLayaway(input, actor) {
    const layawayId = generateId('apt');
    const layawayRef = doc(db, 'layaways', layawayId);
    const counterId = `layaway_${input.branchId}`;
    const counterRef = doc(db, 'counters', counterId);
    const paymentId = generateId('abn');
    const paymentRef = doc(db, 'layaway_payments', paymentId);
    const cleanNotes = truncateStr(input.notes, FIELD_LIMITS.LAYAWAY_NOTES_MAX);
    const cleanRef = truncateStr(input.reference, FIELD_LIMITS.CARD_REF_MAX);

    let generatedFolio = '';
    let createdReceipt: (LayawayPayment & { issuedLocallyAt?: Date }) | null = null;

    try {
      await runTransaction(db, async (tx) => {
        const prodRefs = input.items.map((l) => doc(db, 'products', l.productId));
        const promoRef = input.appliedPromotionId
          ? doc(db, 'promotions', input.appliedPromotionId)
          : null;
        const [counterSnap, promoSnap, ...prodSnaps] = await Promise.all([
          tx.get(counterRef),
          promoRef ? tx.get(promoRef) : Promise.resolve(null),
          ...prodRefs.map((r) => tx.get(r)),
        ]);

        const currentSeq = counterSnap.exists()
          ? Number(counterSnap.data()?.lastSequence) || 0
          : 0;
        const nextSequence = currentSeq + 1;
        generatedFolio = formatLayawayFolio(input.branchId, nextSequence);

        const promoData = promoSnap && promoSnap.exists() ? (promoSnap.data() as Promotion) : null;
        const activePromo =
          promoData &&
          Boolean(promoData.active) &&
          (!promoData.branchId || promoData.branchId === input.branchId)
            ? promoData
            : null;

        const validatedItems: SaleItem[] = [];
        const stockUpdates: { ref: (typeof prodRefs)[number]; stock: StockMap }[] = [];

        for (let i = 0; i < input.items.length; i++) {
          const line = input.items[i];
          const snap = prodSnaps[i];
          if (!snap.exists()) {
            throw new Error(`El producto "${line.productName}" ya no existe en el catálogo.`);
          }
          const fresh = snap.data() as Product;
          const avail = fresh.stock?.[input.branchId] ?? 0;
          if (avail < line.quantity) {
            throw new Error(
              `Stock insuficiente para "${fresh.name}" en ${input.branchName}. Disponible: ${avail}, solicitado: ${line.quantity}.`
            );
          }

          stockUpdates.push({
            ref: prodRefs[i],
            stock: {
              ...fresh.stock,
              [input.branchId]: avail - line.quantity,
            },
          });

          const isPromo = Boolean(line.isPromo);
          const originalPrice = Math.max(0, Number(Number(fresh.price || 0).toFixed(2)));
          const unitPrice = isPromo ? 0 : originalPrice;
          validatedItems.push({
            productId: line.productId,
            sku: fresh.sku,
            name: fresh.name,
            size: fresh.size,
            color: fresh.color,
            unitPrice,
            originalPrice,
            isPromo,
            ...(line.promotionId
              ? { promotionId: truncateStr(line.promotionId, 128) }
              : {}),
            quantity: line.quantity,
            lineTotal: isPromo ? 0 : Number((unitPrice * line.quantity).toFixed(2)),
          });
        }

        if (
          activePromo &&
          activePromo.benefitType === 'package_price' &&
          activePromo.packagePrice !== undefined
        ) {
          const targetSum = Math.max(0, Number(Number(activePromo.packagePrice).toFixed(2)));
          const promoPaidIndices = validatedItems
            .map((it, idx) => (!it.isPromo && it.promotionId === activePromo.id ? idx : -1))
            .filter((idx) => idx >= 0);
          const regularPaidSum = promoPaidIndices.reduce(
            (sum, idx) => sum + validatedItems[idx].lineTotal,
            0
          );
          if (promoPaidIndices.length > 0 && regularPaidSum > targetSum) {
            const ratio = targetSum / regularPaidSum;
            for (const idx of promoPaidIndices) {
              const newLineTotal = Number((validatedItems[idx].lineTotal * ratio).toFixed(2));
              validatedItems[idx].lineTotal = newLineTotal;
              validatedItems[idx].unitPrice = Number(
                (newLineTotal / validatedItems[idx].quantity).toFixed(2)
              );
            }
            const scaledSum = promoPaidIndices.reduce(
              (sum, idx) => sum + validatedItems[idx].lineTotal,
              0
            );
            const diff = Number((targetSum - scaledSum).toFixed(2));
            if (diff !== 0) {
              const firstIdx = promoPaidIndices[0];
              validatedItems[firstIdx].lineTotal = Math.max(
                0,
                Number((validatedItems[firstIdx].lineTotal + diff).toFixed(2))
              );
              validatedItems[firstIdx].unitPrice = Number(
                (validatedItems[firstIdx].lineTotal / validatedItems[firstIdx].quantity).toFixed(2)
              );
            }
          }
        }

        const freshTotal = Number(
          validatedItems.reduce((sum, it) => sum + it.lineTotal, 0).toFixed(2)
        );
        if (input.initialDeposit > freshTotal) {
          throw new Error('El anticipo supera el total actualizado de las prendas.');
        }

        const remainingBalance = Number(Math.max(0, freshTotal - input.initialDeposit).toFixed(2));
        const isSettled = remainingBalance <= 0.009;
        const finalRemaining = isSettled ? 0 : remainingBalance;
        const finalPaid = isSettled ? freshTotal : input.initialDeposit;

        if (counterSnap.exists()) {
          tx.update(counterRef, {
            branchId: counterId,
            lastSequence: nextSequence,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(counterRef, {
            branchId: counterId,
            lastSequence: 1,
            updatedAt: serverTimestamp(),
          });
        }

        for (const upd of stockUpdates) {
          tx.update(upd.ref, {
            stock: upd.stock,
            updatedAt: serverTimestamp(),
          });
        }

        const layawayPayload: Record<string, unknown> = {
          id: layawayId,
          folio: generatedFolio,
          branchId: input.branchId,
          branchName: truncateStr(input.branchName, FIELD_LIMITS.BRANCH_NAME_MAX),
          customerId: input.customer.id,
          customerName: truncateStr(input.customer.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
          customerPhone: truncateStr(input.customer.telefono, FIELD_LIMITS.PHONE_MAX),
          sellerUid: actor.id,
          sellerName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
          sellerUsuario: truncateStr(actor.usuario, FIELD_LIMITS.USERNAME_MAX),
          items: validatedItems,
          total: freshTotal,
          totalPaid: finalPaid,
          remainingBalance: finalRemaining,
          status: isSettled ? 'liquidado' : 'activo',
          notes: cleanNotes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (isSettled) {
          layawayPayload.settledAt = serverTimestamp();
        }
        tx.set(layawayRef, layawayPayload);

        if (finalPaid > 0) {
          const receiptFolio = `AB-${getBranchFolioPrefix(input.branchId)}-${String(nextSequence).padStart(4, '0')}-01`;
          const finalCash =
            input.paymentMethod === 'Efectivo' ? Number(input.cashReceived.toFixed(2)) : finalPaid;
          const finalChange = input.paymentMethod === 'Efectivo' ? input.changeGiven : 0;

          const paymentData = {
            id: paymentId,
            receiptFolio,
            layawayId,
            layawayFolio: generatedFolio,
            branchId: input.branchId,
            branchName: truncateStr(input.branchName, FIELD_LIMITS.BRANCH_NAME_MAX),
            customerId: input.customer.id,
            customerName: truncateStr(input.customer.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
            sellerUid: actor.id,
            sellerName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
            sellerUsuario: truncateStr(actor.usuario, FIELD_LIMITS.USERNAME_MAX),
            amount: finalPaid,
            paymentMethod: input.paymentMethod,
            cashReceived: finalCash,
            changeGiven: finalChange,
            reference: input.paymentMethod === 'Efectivo' ? '' : cleanRef,
            balanceBefore: freshTotal,
            balanceAfter: finalRemaining,
            isInitialDeposit: true,
            createdAt: serverTimestamp(),
          };
          tx.set(paymentRef, paymentData);

          createdReceipt = {
            ...paymentData,
            createdAt: undefined,
            issuedLocallyAt: new Date(),
          };
        }

        const units = validatedItems.reduce((s, it) => s + it.quantity, 0);
        tx.set(
          doc(db, 'audit_logs', generateId('log')),
          buildFirestoreAuditDoc({
            userUid: actor.id,
            userName: actor.nombreCompleto,
            userUsuario: actor.usuario,
            branchId: input.branchId,
            branchName: input.branchName,
            actionType: 'APARTADO_CREADO',
            description: `Nuevo apartado ${generatedFolio} para ${input.customer.nombreCompleto} (${units} u., Total: ${formatCurrency(freshTotal)}, Anticipo: ${formatCurrency(finalPaid)} en ${finalPaid > 0 ? input.paymentMethod : 'Sin anticipo'}).`,
          })
        );
      });

      return { folio: generatedFolio, receipt: createdReceipt };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        msg.includes('Stock insuficiente') ||
        msg.includes('ya no existe') ||
        msg.includes('supera')
      ) {
        throw err;
      }
      handleFirestoreError(err, OperationType.WRITE, `layaways/${layawayId}`);
    }
  },

  async registerPayment(input, actor) {
    const layawayRef = doc(db, 'layaways', input.layawayId);
    const paymentId = generateId('abn');
    const paymentRef = doc(db, 'layaway_payments', paymentId);
    const cleanRef = truncateStr(input.reference, FIELD_LIMITS.CARD_REF_MAX);

    let createdReceipt: (LayawayPayment & { issuedLocallyAt?: Date }) | null = null;
    let isSettled = false;

    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(layawayRef);
        if (!snap.exists()) {
          throw new Error('El apartado ya no existe.');
        }
        const fresh = snap.data() as Layaway;
        if (fresh.status !== 'activo') {
          throw new Error('Este apartado ya no admite abonos porque no está activo.');
        }
        if (input.amount > fresh.remainingBalance + 0.001) {
          throw new Error(
            `El saldo pendiente actualizado es ${formatCurrency(fresh.remainingBalance)}.`
          );
        }

        const nextRemainingRaw = Number((fresh.remainingBalance - input.amount).toFixed(2));
        isSettled = nextRemainingRaw <= 0.009;
        const nextRemaining = isSettled ? 0 : nextRemainingRaw;
        const nextTotalPaid = isSettled
          ? fresh.total
          : Number((fresh.totalPaid + input.amount).toFixed(2));

        const updatePayload: Record<string, unknown> = {
          totalPaid: nextTotalPaid,
          remainingBalance: nextRemaining,
          status: isSettled ? 'liquidado' : 'activo',
          updatedAt: serverTimestamp(),
        };
        if (isSettled) {
          updatePayload.settledAt = serverTimestamp();
        }
        tx.update(layawayRef, updatePayload);

        const suffix = String(Math.floor(Date.now() % 10000)).padStart(4, '0');
        const receiptFolio = `AB-${fresh.folio.replace(/^APT-/, '')}-${suffix}`;
        const finalCash =
          input.paymentMethod === 'Efectivo' ? Number(input.cashReceived.toFixed(2)) : input.amount;
        const finalChange = input.paymentMethod === 'Efectivo' ? input.changeGiven : 0;

        const paymentData = {
          id: paymentId,
          receiptFolio,
          layawayId: fresh.id,
          layawayFolio: fresh.folio,
          branchId: fresh.branchId,
          branchName: fresh.branchName,
          customerId: fresh.customerId,
          customerName: fresh.customerName,
          sellerUid: actor.id,
          sellerName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
          sellerUsuario: truncateStr(actor.usuario, FIELD_LIMITS.USERNAME_MAX),
          amount: input.amount,
          paymentMethod: input.paymentMethod,
          cashReceived: finalCash,
          changeGiven: finalChange,
          reference: input.paymentMethod === 'Efectivo' ? '' : cleanRef,
          balanceBefore: fresh.remainingBalance,
          balanceAfter: nextRemaining,
          isInitialDeposit: false,
          createdAt: serverTimestamp(),
        };
        tx.set(paymentRef, paymentData);

        tx.set(
          doc(db, 'audit_logs', generateId('log')),
          buildFirestoreAuditDoc({
            userUid: actor.id,
            userName: actor.nombreCompleto,
            userUsuario: actor.usuario,
            branchId: fresh.branchId,
            branchName: fresh.branchName,
            actionType: isSettled ? 'APARTADO_LIQUIDADO' : 'ABONO_APARTADO',
            description: isSettled
              ? `Abono final de ${formatCurrency(input.amount)} (${input.paymentMethod}${cleanRef ? `, ref: ${cleanRef}` : ''}) en ${fresh.folio} de ${fresh.customerName}. Apartado LIQUIDADO.`
              : `Abono de ${formatCurrency(input.amount)} (${input.paymentMethod}${cleanRef ? `, ref: ${cleanRef}` : ''}) en ${fresh.folio} de ${fresh.customerName}. Saldo restante: ${formatCurrency(nextRemaining)}.`,
          })
        );

        createdReceipt = {
          ...paymentData,
          createdAt: undefined,
          issuedLocallyAt: new Date(),
        };
      });

      if (!createdReceipt) {
        throw new Error('No se pudo registrar el abono.');
      }
      return { receipt: createdReceipt, settled: isSettled };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('ya no') || msg.includes('saldo')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.UPDATE, `layaways/${input.layawayId}`);
    }
  },

  async markDelivered(layaway, actor) {
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'layaways', layaway.id), {
        status: 'entregado',
        deliveredAt: serverTimestamp(),
        deliveredByUid: actor.id,
        deliveredByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
        updatedAt: serverTimestamp(),
      });

      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: layaway.branchId,
          branchName: layaway.branchName,
          actionType: 'APARTADO_ENTREGADO',
          description: `Entrega física completada del apartado ${layaway.folio} para ${layaway.customerName}.`,
        })
      );

      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `layaways/${layaway.id}`);
    }
  },

  async cancelLayaway({ layaway, reason }, actor) {
    const layawayRef = doc(db, 'layaways', layaway.id);
    try {
      await runTransaction(db, async (tx) => {
        const layawaySnap = await tx.get(layawayRef);
        if (!layawaySnap.exists()) {
          throw new Error('El apartado ya no existe.');
        }
        const fresh = layawaySnap.data() as Layaway;
        if (fresh.status === 'entregado' || fresh.status === 'cancelado') {
          throw new Error('Este apartado ya fue entregado o cancelado.');
        }

        const prodRefs = fresh.items.map((it) => doc(db, 'products', it.productId));
        const prodSnaps = await Promise.all(prodRefs.map((r) => tx.get(r)));

        for (let i = 0; i < fresh.items.length; i++) {
          const item = fresh.items[i];
          const pSnap = prodSnaps[i];
          if (pSnap.exists()) {
            const pData = pSnap.data() as Product;
            const currentBranchStock = pData.stock?.[fresh.branchId] ?? 0;
            tx.update(prodRefs[i], {
              stock: {
                ...pData.stock,
                [fresh.branchId]: currentBranchStock + item.quantity,
              },
              updatedAt: serverTimestamp(),
            });
          }
        }

        tx.update(layawayRef, {
          status: 'cancelado',
          cancelledAt: serverTimestamp(),
          cancelledByUid: actor.id,
          cancelledByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
          cancellationReason: reason,
          updatedAt: serverTimestamp(),
        });

        tx.set(
          doc(db, 'audit_logs', generateId('log')),
          buildFirestoreAuditDoc({
            userUid: actor.id,
            userName: actor.nombreCompleto,
            userUsuario: actor.usuario,
            branchId: fresh.branchId,
            branchName: fresh.branchName,
            actionType: 'APARTADO_CANCELADO',
            description: `Cancelación de apartado ${fresh.folio} (${fresh.customerName}). Stock devuelto a ${fresh.branchName}. Motivo: ${reason}.`,
          })
        );
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('ya fue') || msg.includes('ya no')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.UPDATE, `layaways/${layaway.id}`);
    }
  },
};

const customerService: ICustomerService = {
  subscribeCustomers(onData, onError) {
    const q = query(
      collection(db, 'customers'),
      orderBy('nombreCompleto', 'asc'),
      limit(500)
    );
    return onSnapshot(
      q,
      (snap) => {
        onData(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Customer, 'id'>) })));
      },
      (err) => {
        if (onError) {
          onError(err);
          return;
        }
        handleFirestoreError(err, OperationType.LIST, 'customers');
      }
    );
  },

  async createCustomer(input, branchId, branchName, actor) {
    const customerId = generateId('cli');
    const newCustomer: Customer = {
      id: customerId,
      nombreCompleto: input.nombreCompleto,
      telefono: input.telefono,
      email: input.email,
      fechaEvento: input.fechaEvento,
      notas: input.notas,
      datosFiscales: input.datosFiscales,
      createdByUid: actor.id,
      createdByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
    };

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'customers', customerId), {
        ...newCustomer,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId,
          branchName,
          actionType: 'CREACION_CLIENTE',
          description: `Alta de cliente "${input.nombreCompleto}" (WhatsApp/Tel: ${input.telefono}${input.fechaEvento ? `, Evento: ${input.fechaEvento}` : ''}${input.datosFiscales.rfc ? `, RFC: ${input.datosFiscales.rfc}` : ''}).`,
        })
      );
      await batch.commit();
      return newCustomer;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'customers');
    }
  },

  async updateCustomer(existingCustomer, input, branchId, branchName, actor) {
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'customers', existingCustomer.id), {
        nombreCompleto: input.nombreCompleto,
        telefono: input.telefono,
        email: input.email,
        fechaEvento: input.fechaEvento,
        notas: input.notas,
        datosFiscales: input.datosFiscales,
        updatedAt: serverTimestamp(),
      });

      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId,
          branchName,
          actionType: 'EDICION_CLIENTE',
          description: `Actualización de expediente de cliente "${input.nombreCompleto}" (Tel: ${input.telefono}${input.datosFiscales.rfc ? `, RFC: ${input.datosFiscales.rfc}` : ''}).`,
        })
      );

      await batch.commit();
      return {
        ...existingCustomer,
        nombreCompleto: input.nombreCompleto,
        telefono: input.telefono,
        email: input.email,
        fechaEvento: input.fechaEvento,
        notas: input.notas,
        datosFiscales: input.datosFiscales,
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `customers/${existingCustomer.id}`);
    }
  },

  async deleteCustomer(customer, branchId, branchName, actor) {
    try {
      const layawaysSnap = await getDocs(
        query(
          collection(db, 'layaways'),
          where('customerId', '==', customer.id),
          limit(1)
        )
      );
      if (!layawaysSnap.empty) {
        throw new Error(
          'No se puede quitar este cliente porque tiene apartados registrados en su historial.'
        );
      }

      const batch = writeBatch(db);
      batch.delete(doc(db, 'customers', customer.id));
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId,
          branchName,
          actionType: 'ELIMINACION_CLIENTE',
          description: `Baja de cliente "${customer.nombreCompleto}" (WhatsApp/Tel: ${customer.telefono}).`,
        })
      );
      await batch.commit();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('apartados registrados')) {
        throw err;
      }
      handleFirestoreError(err, OperationType.DELETE, `customers/${customer.id}`);
    }
  },
};

function sanitizeFirestorePromotionItems(items: PromotionItem[]): PromotionItem[] {
  return items.slice(0, 30).map((it) => {
    const base: PromotionItem = {
      matchType: it.matchType === 'category' ? 'category' : 'product',
      quantity: Math.min(100, Math.max(1, Math.floor(Number(it.quantity) || 1))),
      isGift: Boolean(it.isGift),
    };
    if (base.matchType === 'product') {
      if (it.productId) base.productId = truncateStr(it.productId, 128);
      if (it.sku) base.sku = truncateStr(it.sku, FIELD_LIMITS.SKU_MAX);
      if (it.productName) base.productName = truncateStr(it.productName, FIELD_LIMITS.PRODUCT_NAME_MAX);
      if (it.category) base.category = truncateStr(it.category, FIELD_LIMITS.CATEGORY_MAX);
    } else if (it.category) {
      base.category = truncateStr(it.category, FIELD_LIMITS.CATEGORY_MAX);
    }
    return base;
  });
}

const promotionService: IPromotionService = {
  subscribePromotions(onData, onError) {
    const q = query(
      collection(db, 'promotions'),
      orderBy('createdAt', 'desc'),
      limit(500)
    );
    return onSnapshot(
      q,
      (snap) => {
        onData(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Promotion, 'id'>),
          }))
        );
      },
      (err) => {
        if (onError) {
          onError(err);
          return;
        }
        handleFirestoreError(err, OperationType.LIST, 'promotions');
      }
    );
  },

  async createPromotion(input, actor) {
    const promoId = generateId('promo');
    const cleanName = truncateStr(input.name, FIELD_LIMITS.PROMO_NAME_MAX);
    const cleanDesc = truncateStr(input.description || '', FIELD_LIMITS.PROMO_DESC_MAX);
    const cleanItems = sanitizeFirestorePromotionItems(input.items);
    const cleanBranchId =
      input.branchId && input.branchId !== 'general' && input.branchId !== 'all'
        ? truncateStr(input.branchId, 128)
        : null;

    const payload: Record<string, unknown> = {
      id: promoId,
      name: cleanName,
      description: cleanDesc,
      branchId: cleanBranchId,
      benefitType: input.benefitType,
      active: Boolean(input.active),
      items: cleanItems,
      createdByUid: actor.id,
      createdByName: truncateStr(actor.nombreCompleto, FIELD_LIMITS.DISPLAY_NAME_MAX),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (input.benefitType === 'package_price') {
      payload.packagePrice = Math.max(0, Number(Number(input.packagePrice || 0).toFixed(2)));
    }
    if (input.startDate?.trim()) {
      payload.startDate = truncateStr(input.startDate.trim(), FIELD_LIMITS.DATE_STR_MAX);
    }
    if (input.endDate?.trim()) {
      payload.endDate = truncateStr(input.endDate.trim(), FIELD_LIMITS.DATE_STR_MAX);
    }

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'promotions', promoId), payload);
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: cleanBranchId || actor.sucursalAsignada || 'all',
          branchName: cleanBranchId ? cleanBranchId : 'General',
          actionType: 'PROMOCION_CREADA',
          description: `Promoción creada "${cleanName}" (${cleanBranchId ? `Sucursal: ${cleanBranchId}` : 'General - Todas las sucursales'}, ${input.benefitType === 'package_price' ? `Paquete ${formatCurrency(Number(input.packagePrice || 0))}` : 'Artículos de regalo'}, ${cleanItems.length} regla(s)).`,
        })
      );
      await batch.commit();

      return {
        id: promoId,
        name: cleanName,
        description: cleanDesc,
        branchId: cleanBranchId,
        benefitType: input.benefitType,
        ...(input.benefitType === 'package_price'
          ? { packagePrice: Number(payload.packagePrice) }
          : {}),
        ...(payload.startDate ? { startDate: String(payload.startDate) } : {}),
        ...(payload.endDate ? { endDate: String(payload.endDate) } : {}),
        active: Boolean(input.active),
        items: cleanItems,
        createdByUid: actor.id,
        createdByName: actor.nombreCompleto,
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `promotions/${promoId}`);
    }
  },

  async updatePromotion(existingPromotion, input, actor) {
    const cleanName = truncateStr(input.name, FIELD_LIMITS.PROMO_NAME_MAX);
    const cleanDesc = truncateStr(input.description || '', FIELD_LIMITS.PROMO_DESC_MAX);
    const cleanItems = sanitizeFirestorePromotionItems(input.items);
    const cleanBranchId =
      input.branchId && input.branchId !== 'general' && input.branchId !== 'all'
        ? truncateStr(input.branchId, 128)
        : null;

    const nextPackagePrice =
      input.benefitType === 'package_price'
        ? Math.max(0, Number(Number(input.packagePrice || 0).toFixed(2)))
        : undefined;
    const nextStartDate = input.startDate?.trim()
      ? truncateStr(input.startDate.trim(), FIELD_LIMITS.DATE_STR_MAX)
      : undefined;
    const nextEndDate = input.endDate?.trim()
      ? truncateStr(input.endDate.trim(), FIELD_LIMITS.DATE_STR_MAX)
      : undefined;

    const updateFields: Record<string, unknown> = {
      name: cleanName,
      description: cleanDesc,
      branchId: cleanBranchId,
      benefitType: input.benefitType,
      packagePrice: nextPackagePrice !== undefined ? nextPackagePrice : deleteField(),
      startDate: nextStartDate !== undefined ? nextStartDate : deleteField(),
      endDate: nextEndDate !== undefined ? nextEndDate : deleteField(),
      active: Boolean(input.active),
      items: cleanItems,
      updatedAt: serverTimestamp(),
    };

    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'promotions', existingPromotion.id), updateFields);
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: cleanBranchId || actor.sucursalAsignada || 'all',
          branchName: cleanBranchId ? cleanBranchId : 'General',
          actionType: 'PROMOCION_EDITADA',
          description: `Promoción actualizada "${cleanName}" (${cleanBranchId ? `Sucursal: ${cleanBranchId}` : 'General - Todas las sucursales'}, ${input.active ? 'Activa' : 'Inactiva'}).`,
        })
      );
      await batch.commit();

      return {
        ...existingPromotion,
        name: cleanName,
        description: cleanDesc,
        branchId: cleanBranchId,
        benefitType: input.benefitType,
        packagePrice: nextPackagePrice,
        startDate: nextStartDate,
        endDate: nextEndDate,
        active: Boolean(input.active),
        items: cleanItems,
      };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `promotions/${existingPromotion.id}`);
    }
  },

  async togglePromotion(promotion, active, actor) {
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'promotions', promotion.id), {
        active,
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: actor.sucursalAsignada || 'all',
          branchName: 'General',
          actionType: 'PROMOCION_EDITADA',
          description: `Promoción "${promotion.name}" ${active ? 'activada' : 'desactivada'}.`,
        })
      );
      await batch.commit();
      return { ...promotion, active };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `promotions/${promotion.id}`);
    }
  },

  async deletePromotion(promotion, actor) {
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'promotions', promotion.id));
      batch.set(
        doc(db, 'audit_logs', generateId('log')),
        buildFirestoreAuditDoc({
          userUid: actor.id,
          userName: actor.nombreCompleto,
          userUsuario: actor.usuario,
          branchId: actor.sucursalAsignada || 'all',
          branchName: 'General',
          actionType: 'PROMOCION_ELIMINADA',
          description: `Promoción eliminada "${promotion.name}".`,
        })
      );
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `promotions/${promotion.id}`);
    }
  },
};

export const firestoreDataProvider: IDataProvider = {
  mode: 'firestore',
  authService,
  inventoryService,
  salesService,
  layawayService,
  customerService,
  promotionService,
  logService,
};
