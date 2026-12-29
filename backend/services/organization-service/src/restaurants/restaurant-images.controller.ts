import { CurrentUser, Permissions, Public } from '@aahar/auth';
import type { JwtRequestUser } from '@aahar/auth';
import {
  BadRequestException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { PrismaService } from '../common/prisma/prisma.service';
import { getActorId } from '../common/request-context';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const extensions: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const imageName =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:jpg|png|webp)$/;

/** The image type from the file's own first bytes; the browser's declared type is not trusted. */
function imageType(bytes: Buffer): string | null {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).toString('latin1') === '\x89PNG\r\n\x1a\n') return 'image/png';
  if (
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

/**
 * Restaurants' pictures, kept in the database: the portal's own disk is emptied at every deploy,
 * and it serves no file added after it started.
 */
@ApiTags('restaurants')
@Controller('restaurants/images')
export class RestaurantImagesController {
  constructor(private readonly prisma: PrismaService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiConsumes('multipart/form-data')
  @Permissions('RESTAURANT_CREATE', 'RESTAURANT_UPDATE')
  // Read only once the guards have let the user in, and never past the limit.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } }))
  @ApiOperation({ summary: 'Upload a restaurant picture (JPG, PNG or WEBP, up to 5 MB)' })
  @ApiOkResponse({ description: 'Its address, to save on the restaurant.' })
  async upload(
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @CurrentUser() user: JwtRequestUser | undefined,
  ) {
    if (!file) throw new BadRequestException('Choose an image to upload.');

    const contentType = imageType(file.buffer);

    if (!contentType) {
      throw new BadRequestException('Only JPG, PNG, or WEBP images are allowed.');
    }

    const { id } = await this.prisma.restaurantImage.create({
      data: { contentType, createdBy: getActorId(user), data: new Uint8Array(file.buffer) },
      select: { id: true },
    });

    return {
      // Under the portal's address, where the ingress (in dev, its rewrite) sends /api/v1 here.
      data: { url: `/api/v1/restaurants/images/${id}.${extensions[contentType]}` },
      message: 'Success',
      success: true,
    };
  }

  // Guests see these on the QR menu, with no sign-in; a hospital's Wi-Fi is one address for many.
  @Get(':name')
  @Public()
  @Throttle({ default: { limit: 3000, ttl: 60_000 } })
  // A new picture gets a new address, so a browser asks for each only once.
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  @ApiOperation({ summary: 'A restaurant picture' })
  @ApiOkResponse({ description: 'The image.' })
  async image(@Param('name') name: string) {
    const id = imageName.exec(name)?.[1];
    const image = id
      ? await this.prisma.restaurantImage.findUnique({
          select: { contentType: true, data: true },
          where: { id },
        })
      : null;

    if (!image) throw new NotFoundException('Image not found.');

    return new StreamableFile(image.data, { type: image.contentType });
  }
}
