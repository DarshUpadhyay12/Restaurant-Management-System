import { Router } from 'express';
import { analyticsRouter } from '../modules/analytics/analytics.routes.js';
import { authRouter, staffAdminRouter } from '../modules/auth/auth.routes.js';
import { healthRouter } from '../modules/health/health.routes.js';
import { kdsRouter } from '../modules/kds/kds.routes.js';
import { adminMenuRouter, publicMenuRouter } from '../modules/menu/menu.routes.js';
import { adminOrdersRouter, customerOrdersRouter } from '../modules/orders/order.routes.js';
import { paymentRouter } from '../modules/payments/payment.routes.js';
import { adminQrTablesRouter } from '../modules/qr-tables/admin-qr.routes.js';
import { qrRouter } from '../modules/qr-tables/qr.routes.js';
import { customerAiRouter } from '../modules/customer-ai/customer-ai.routes.js';

export const apiV1Router = Router();

apiV1Router.use('/health', healthRouter);
apiV1Router.use('/auth', authRouter);
apiV1Router.use('/menu', publicMenuRouter);
apiV1Router.use('/qr', qrRouter);
apiV1Router.use('/orders', customerOrdersRouter);
apiV1Router.use('/payments', paymentRouter);
apiV1Router.use('/kds', kdsRouter);
apiV1Router.use('/customer/ai', customerAiRouter); // NEW: Customer AI chat
apiV1Router.use('/admin/staff', staffAdminRouter);
apiV1Router.use('/admin/menu', adminMenuRouter);
apiV1Router.use('/admin/orders', adminOrdersRouter);
apiV1Router.use('/admin/analytics', analyticsRouter);
apiV1Router.use('/admin', adminQrTablesRouter);