-- CreateEnum
CREATE TYPE "QrCodeStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateTable
CREATE TABLE "TableQrCode" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "tableId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEncrypted" TEXT NOT NULL,
    "status" "QrCodeStatus" NOT NULL DEFAULT 'ACTIVE',
    "totalScans" INTEGER NOT NULL DEFAULT 0,
    "lastScannedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "revokedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TableQrCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TableQrCode_tokenHash_key" ON "TableQrCode"("tokenHash");

-- CreateIndex
CREATE INDEX "TableQrCode_tableId_status_idx" ON "TableQrCode"("tableId", "status");

-- CreateIndex
CREATE INDEX "TableQrCode_restaurantId_status_idx" ON "TableQrCode"("restaurantId", "status");

-- AddForeignKey
ALTER TABLE "TableQrCode" ADD CONSTRAINT "TableQrCode_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TableQrCode" ADD CONSTRAINT "TableQrCode_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "Table"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TableQrCode" ADD CONSTRAINT "TableQrCode_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TableQrCode" ADD CONSTRAINT "TableQrCode_revokedByUserId_fkey" FOREIGN KEY ("revokedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Enforce at most ONE ACTIVE QR code per table
CREATE UNIQUE INDEX "TableQrCode_tableId_active_key" ON "TableQrCode"("tableId") WHERE "status" = 'ACTIVE';
