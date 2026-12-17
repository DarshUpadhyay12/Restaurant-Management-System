import { Router } from 'express';
import { asyncHandler } from '../../middleware/error.middleware.js';
import { customerAiService } from './customer-ai.service.js';

const router = Router();

// POST /api/v1/customer/ai/chat
// Customer AI chat endpoint — requires valid QR guest session
// Read-only: never modifies cart, orders, or payments
router.post(
  '/chat',
  asyncHandler(async (req: any, res) => {
    const { message } = req.body as { message: string };

    if (!message || message.trim().length === 0) {
      throw new Error('Message is required');
    }

    // Process the AI chat request
    const result = await customerAiService.handleAiChat(req, message.trim());

    res.status(200).json({
      success: true,
      data: {
        reply: result.reply,
        conversationId: result.conversationId,
        itemsReferenced: result.itemsReferenced,
        warnings: result.warnings,
      },
    });
  }),
);

export const customerAiRouter = router;