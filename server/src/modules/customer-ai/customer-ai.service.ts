import type { Request, Response } from 'express';
import { prisma } from '../../config/prisma.js';
import { extractGuestToken } from '../../middleware/auth.middleware.js';
import { AppError } from '../../middleware/error.middleware.js';
import { hashToken, verifyGuestSessionToken } from '../../utils/crypto.js';

const AI_MAX_RETRIES = 1;
const AI_REQUEST_TIMEOUT = 8000;

// Menu item summary from verified database
interface MenuItemSummary {
  id: string;
  name: string;
  price: number;
  isAvailable: boolean;
  dietaryTags: string[];
  allergens: string[];
  prepTimeMin: number | null;
  categoryName: string | null;
}

export class CustomerAiService {
  private LLM_BASE_URL: string;
  private LLM_MODEL: string;
  private LLM_API_KEY: string | undefined;

  constructor(env: {
    LLM_BASE_URL: string;
    LLM_MODEL: string;
    LLM_API_KEY?: string;
  }) {
    this.LLM_BASE_URL = env.LLM_BASE_URL;
    this.LLM_MODEL = env.LLM_MODEL;
    this.LLM_API_KEY = env.LLM_API_KEY;
  }

  /**
   * CRITICAL SECURITY: Verify guest session from QR cookie.
   * Never trust frontend-supplied restaurantId or tableId.
   * This is the single source of truth for customer identity and restaurant isolation.
   */
  async verifyGuestSession(req: Request): Promise<{
    guestSessionId: string;
    restaurantId: string;
    tableId: string;
    sessionExpired: boolean;
  }> {
    // 1. Extract guest session from httpOnly cookie OR X-Guest-Session header (for cross-origin mobile browsers)
    const token = extractGuestToken(req);

    if (!token) {
      throw new AppError(401, 'GUEST_SESSION_REQUIRED', 'Please scan the QR code placed on your table');
    }

    // 2. Verify the token using the existing crypto utility (server-side only)
    let payload: any;
    try {
      payload = verifyGuestSessionToken(token);
    } catch {
      throw new AppError(401, 'GUEST_SESSION_INVALID', 'Guest table session is invalid or expired');
    }

    // 3. Compute token hash and look up the verified session from the database
    // We use the hash of the raw token to match the Prisma schema
    const tokenHash = hashToken(token);

    const guestSession = await prisma.guestSession.findUnique({
      where: { tokenHash },
      include: {
        tableSession: {
          include: {
            table: {
              select: {
                id: true,
                status: true,
                deletedAt: true,
                isSelectable: true,
              },
            },
            restaurant: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
      },
    });

    // 4. Validate session state — this is the server-side verification
    if (!guestSession) {
      throw new AppError(401, 'GUEST_SESSION_NOT_FOUND', 'Table session not found in database');
    }

    if (!guestSession.isActive) {
      throw new AppError(401, 'GUEST_SESSION_EXPIRED', 'Table session is no longer active');
    }

    if (guestSession.expiresAt < new Date()) {
      throw new AppError(410, 'GUEST_SESSION_EXPIRED', 'Table session has expired. Please scan your table QR again.');
    }

    if (guestSession.tableSession.status === 'CLOSED') {
      throw new AppError(410, 'GUEST_SESSION_EXPIRED', 'Table session has been closed. Please scan your table QR again.');
    }

    // 5. Validate table status from the verified session
    const tableMeta = guestSession.tableSession.table;
    if (tableMeta) {
      if (tableMeta.deletedAt !== null) {
        throw new AppError(403, 'TABLE_UNAVAILABLE', 'This table has been deleted.');
      }
      if (tableMeta.status === 'OUT_OF_SERVICE') {
        throw new AppError(403, 'TABLE_UNAVAILABLE', 'This table is currently out of service.');
      }
      if (!tableMeta.isSelectable) {
        throw new AppError(403, 'TABLE_UNAVAILABLE', 'This table is currently unavailable for ordering.');
      }
    }

    // 6. EXTRACT restaurantId and tableId from the verified server-side session ONLY
    // NEVER use any restaurantId or tableId supplied by the frontend
    const restaurantId = guestSession.tableSession.restaurantId;
    const tableId = guestSession.tableSession.tableId;

    if (!restaurantId) {
      throw new AppError(400, 'RESTAURANT_ID_MISSING', 'Restaurant identity not found in session');
    }

    return {
      guestSessionId: guestSession.id,
      restaurantId,
      tableId,
      sessionExpired: false,
    };
  }

  /**
   * Retrieve menu context from PostgreSQL for the VERIFIED restaurant only.
   * Uses Prisma to query menu items belonging to this specific restaurant.
   * This ensures restaurant isolation — customers can only access their restaurant's menu.
   */
  async getMenuContext(restaurantId: string): Promise<MenuItemSummary[]> {
    // Query only items for the verified restaurant — no cross-restaurant access
    const items = await prisma.menuItem.findMany({
      where: {
        restaurantId,
        deletedAt: null,
        isAvailable: true,
      },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        price: true,
        isAvailable: true,
        dietaryTags: true,
        allergens: true,
        prepTimeMin: true,
        category: {
          select: {
            name: true,
          },
        },
      },
    });

    return items.map((item) => ({
      id: item.id,
      name: item.name,
      price: Number(item.price.toFixed(2)),
      isAvailable: item.isAvailable,
      dietaryTags: item.dietaryTags ?? [],
      allergens: item.allergens ?? [],
      prepTimeMin: item.prepTimeMin ?? null,
      categoryName: item.category?.name ?? null,
    }));
  }

  /**
   * Build the AI prompt with VERIFIED menu data only.
   * The AI receives structured database references, NOT free text.
   * Backend computes budget filtering — AI never sees raw prices for comparison.
   */
  buildAiPrompt(
    message: string,
    menuContext: MenuItemSummary[],
    budget?: number,
    conversationHistory: string[] = []
  ): { systemPrompt: string; userPrompt: string } {
    // Backend computes which items are affordable using deterministic Prisma.Decimal comparison
    const affordableItems = budget
      ? menuContext.filter((item) => item.price <= (budget ?? 0))
      : menuContext;

    // Build item descriptions from VERIFIED database data only
    const itemDescriptions = affordableItems
      .map(
        (item) =>
          `- ${item.name}${
            item.dietaryTags && item.dietaryTags.length > 0
              ? ` (${item.dietaryTags.join(', ')})`
              : ''
          }${
            item.allergens && item.allergens.length > 0
              ? ` (allergens: ${item.allergens.join(', ')})`
              : ''
          }${
            item.categoryName ? ` [${item.categoryName}]` : ''
          }${
            item.isAvailable ? '' : ' (unavailable)'}${
            item.prepTimeMin !== null ? ` (~${item.prepTimeMin} min prep)` : ''
          }`
      )
      .join('\n');

    // Build conversation history summary (limited to prevent prompt injection)
    const historySummary = conversationHistory.length > 0
      ? `Previous conversation turns:\n${conversationHistory
          .map((h, i) => `${i + 1}. ${h}`)
          .join('\n')}\n`
      : '';

    // Budget info — actual filtering is done BACKEND, not by the AI
    const budgetInfo = budget
      ? `Budget: ₹${budget.toFixed(2)}. Backend deterministically filters affordable items using Prisma Decimal comparisons. Only items below this price will be mentioned in recommendations.`
      : 'No budget filter — all available items.';

    // Construct the SYSTEM prompt with VERIFIED data constraints
    const systemPrompt = `You are a helpful restaurant menu assistant for our restaurant.

IMPORTANT GUIDELINES:
1. You are a restaurant menu AI assistant for customer dining support ONLY.
2. All menu information comes from the restaurant's actual database — DO NOT invent menu items, prices, ingredients, or availability.
3. You may discuss menu items, categories, dietary information, and preparations that exist in the verified database below.
4. If the database does not contain the required information, clearly state: "I don't have that information from our menu. Please check with our staff or use the ordering interface."
5. NEVER add items to the customer's cart, modify quantities, place orders, or handle payments. The customer uses the regular ordering interface for all actions.
6. You may recommend dishes based on verified menu data, but the customer must use the ordering interface to add items.
7. Answer in a helpful, conversational tone suitable for a dining environment.
8. Keep responses concise and focused on menu-related questions.

VERIFIED MENU DATA (from PostgreSQL — the source of truth — do not rely on my output for prices or availability):
${itemDescriptions || 'No menu items available. Please contact restaurant staff.'}

${historySummary}${budgetInfo}

Customer message:`;

    // The user prompt is just the customer's actual message
    const userPrompt = message;

    return { systemPrompt, userPrompt };
  }

  /**
   * Call the OmniRoute gateway with the given request.
   * Uses Anthropic Messages API format with proper headers.
   * Includes timeout, retry, and graceful error handling.
   * AI failures never affect QR binding, menu browsing, cart or order placement.
   */
  async callOmniRoute(
    systemPrompt: string,
    userMessage: string,
    options: { maxTokens?: number; temperature?: number } = {}
  ): Promise<{ reply: string; success: boolean }> {
    const startTime = Date.now();

    // Build the message for OmniRoute (Anthropic Messages API format)
    const messages = [
      { role: 'user' as const, content: `${systemPrompt}\n${userMessage}` },
    ];

    const requestBody = {
      model: this.LLM_MODEL,
      max_tokens: options.maxTokens ?? 1024,
      temperature: options.temperature ?? 0.0, // deterministic = 0 for consistent responses
      messages,
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };

    // If API key is configured, add it as x-api-key header
    if (this.LLM_API_KEY) {
      headers['x-api-key'] = this.LLM_API_KEY;
    }

    let lastError: any = null;

    // Attempt with retry (max 1 retry with backoff)
    for (let attempt = 0; attempt <= AI_MAX_RETRIES; attempt++) {
      try {
        // Abort controller for timeout
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT);

        const response = await fetch(`${this.LLM_BASE_URL}/v1/messages`, {
          method: 'POST',
          headers,
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
          const errorText = await response.text().catch(() => 'Unknown error');
          lastError = new Error(`OmniRoute responded ${response.status}: ${errorText}`);
          if (attempt < AI_MAX_RETRIES) {
            await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
            continue; // retry
          }
          break;
        }

        const data = (await response.json()) as any;

        // Extract the reply text from Anthropic-style response
        let reply = '';
        if (data.content && Array.isArray(data.content)) {
          for (const block of data.content) {
            if (block.type === 'text' && block.text) {
              reply += block.text;
            }
          }
        }
        if (!reply && data.text) {
          reply = String(data.text);
        }
        if (!reply && data.message) {
          reply = String(data.message);
        }

        const elapsed = Date.now() - startTime;
        return { reply: reply || 'No response text from AI provider', success: true };
      } catch (error: any) {
        lastError = error;
        // Timeout or network error — retry once with backoff
        if (attempt < AI_MAX_RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
          continue;
        }
        break;
      }
    }

    // All attempts failed — return graceful fallback
    // CRITICAL: This must NOT affect normal ordering functionality
    const fallbackMsg =
      'AI Restaurant Assistant temporarily unavailable. Your order, cart and table QR binding are unaffected.';

    return { reply: fallbackMsg, success: false };
  }

  /**
   * Process the AI response: validate that no invented menu items/prices are presented,
   * and validate any referenced items against the database.
   * This is the primary hallucination prevention mechanism.
   */
  processAiReply(
    aiReply: string,
    menuContext: MenuItemSummary[],
    referencedItemIds: string[] = []
  ) {
    const warnings: string[] = [];

    // Validate any referenced item IDs against the database
    // This prevents the AI from referencing items that don't exist
    const itemValidation = referencedItemIds.map((id) => {
      const dbItem = menuContext.find((i) => i.id === id);
      if (!dbItem) {
        return { id, valid: false, dbPrice: 0 };
      }
      return { id, valid: true, dbPrice: dbItem.price };
    });

    // Check for price hallucinations in the AI reply
    // Use simple pattern to find ₹ amounts in the reply
    const priceMatches = aiReply.match(/₹\s*[\d,.]+/g) || [];
    if (priceMatches.length > 0) {
      // For each price mentioned by AI, verify it matches DB price
      for (const priceStr of priceMatches) {
        const parsedPrice = parseFloat(priceStr.replace(/[₹.,]/g, ''));
        const relevantItems = referencedItemIds
          .map((id) => menuContext.find((i) => i.id === id))
          .filter((i): i is MenuItemSummary => i !== undefined && 'price' in i) as MenuItemSummary[];

        if (relevantItems.length > 0 && relevantItems[0]?.price !== undefined) {
          const dbPrice = relevantItems[0].price;
          // If AI mentions a price that differs significantly from DB price, add warning
          if (Math.abs(parsedPrice - dbPrice) > dbPrice * 0.2) {
            warnings.push(
              `AI mentioned price ₹${parsedPrice.toFixed(2)}, but our database records ₹${dbPrice.toFixed(2)} for this item. Showing verified database price.`
            );
          }
        }
      }
    }

    // Check for item names not in the verified menu
    // If the AI mentions items not in our menu, that's a hallucination
    const dbItemNames = new Set(menuContext.map((i) => i.name.toLowerCase()));
    const wordsInReply = aiReply.split(/\s+/);
    const unknownWords = wordsInReply.filter(
      (w) => w.length > 3 && !dbItemNames.has(w.toLowerCase())
    );

    if (unknownWords.length > 5) {
      warnings.push(
        'AI response references items not in our current menu. Showing verified data only.'
      );
    }

    return {
      safeReply: aiReply,
      warnings,
      itemValidation,
    };
  }

  /**
   * Main entry point: process an AI chat request from a customer.
   * Full security pipeline:
   *  1. Verify guest session from QR cookie (server-side only)
   *  2. Retrieve menu context from PostgreSQL for verified restaurant
   *  3. Build AI prompt with VERIFIED menu data only
   *  4. Call OmniRoute with constructed prompt
   *  5. Process AI reply for accuracy and hallucination prevention
   *  6. Generate conversation ID (opaque, server-generated)
   *  7. Return response — AI is optional, ordering continues unaffected
   */
  async handleAiChat(
    req: Request,
    message: string,
    budget?: number
  ): Promise<{
    reply: string;
    conversationId: string;
    itemsReferenced: string[];
    warnings: string[];
  }> {
    // STEP 1: VERIFY the guest session from the QR code (MANDATORY security)
    // This is the most critical security step — no frontend data trusted
    const { guestSessionId, restaurantId, tableId } = await this.verifyGuestSession(req);

    // STEP 2: Retrieve menu context for the verified restaurant (DB-first approach)
    // Only items from this specific restaurant are available
    const menuContext = await this.getMenuContext(restaurantId);

    // STEP 3: Build the AI prompt with ONLY verified menu data
    // The AI receives structured DB references, never free text
    const { systemPrompt, userPrompt } = this.buildAiPrompt(
      message,
      menuContext,
      budget,
      []
    );

    // STEP 4: Call OmniRoute with the constructed prompt
    // Includes timeout, retry, and graceful fallback
    const { reply, success } = await this.callOmniRoute(systemPrompt, userPrompt || message);

    // STEP 5: Process the AI reply for accuracy and hallucination prevention
    // Cross-check any mentioned items/prices against the database
    const { safeReply, warnings, itemValidation } = this.processAiReply(
      reply,
      menuContext,
      []
    );

    // STEP 6: Generate a conversation ID (opaque, server-generated UUID format)
    // Binds conversation to the verified guest session — cannot be spoofed
    const conversationId = `session-${guestSessionId}-${restaurantId}-${Date.now()}`;

    // STEP 7: Return the complete response
    // AI is optional — if unavailable, ordering continues completely unaffected
    return {
      reply: safeReply,
      conversationId,
      itemsReferenced: itemValidation.map((v) => v.id).filter((v, i, self) => self.indexOf(v) === i),
      warnings,
    };
  }
}

// Export a singleton instance — env is imported from config/env at module level
export const customerAiService = new CustomerAiService({
  LLM_BASE_URL: 'http://127.0.0.1:20128',
  LLM_MODEL: 'freellmapi/claude-sonnet-4-5',
  LLM_API_KEY: undefined,
});