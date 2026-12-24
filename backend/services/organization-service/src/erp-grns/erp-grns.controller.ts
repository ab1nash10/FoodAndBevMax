import { CurrentUser, Permissions, Public, Roles } from '@aahar/auth';
import type { JwtRequestUser } from '@aahar/auth';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseArrayPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { getActorId, getIpAddress, type RequestContextLike } from '../common/request-context';
import {
  CloseGrnEntryDto,
  ErpGrnRowDto,
  ErpGrnSettingsDto,
  ErpStockQueryDto,
  FillGrnRowDto,
  ListGrnEntriesQueryDto,
  ListGrnRefusalsQueryDto,
  ScanGrnBatchDto,
  SetGrnEntryRerunDto,
} from './dto/erp-grn.dto';
import { ErpGrnsService } from './erp-grns.service';
import { ErpRequestFilter } from './erp-request.filter';
import { ErpSignatureGuard } from './erp-signature.guard';

/** For the ERP only: no user sign-in, every request signed instead (see ErpSignatureGuard). */
@ApiHeader({ name: 'X-Api-Key', required: true })
@ApiHeader({ description: 'India time, dd/MM/yyyy/HH/mm', name: 'X-Timestamp', required: true })
@ApiHeader({
  description: 'SHA-512 hex of api_key|GRN|X-Timestamp|token (the token is the shared secret)',
  name: 'X-Signature',
  required: true,
})
@ApiTags('erp-grns')
@Public()
@UseGuards(ErpSignatureGuard)
// Every failure the ERP gets, from any of its calls, in one shape: success false + errors.
@UseFilters(ErpRequestFilter)
@Controller('erp')
export class ErpGrnsController {
  constructor(private readonly erpGrns: ErpGrnsService) {}

  @Post('grns')
  @HttpCode(200)
  @ApiOperation({
    description:
      'Every field but MRP is required on every row, unless a Super Admin has changed which ' +
      'fields are required. A row missing one is refused (422), naming it.',
    summary: 'Send a GRN: a JSON array of its rows, one per batch, all with the same grn_No',
  })
  @ApiBody({ type: [ErpGrnRowDto] })
  @ApiOkResponse({
    description:
      'Saved and its stock moved (the same grn_No again adds its rows to that GRN): ' +
      '{ transaction_number, message: "Request Sent Successfully!!", success: true }, ' +
      'plus shortfalls: [{ batch, part_item_code, requested, returned, owed }] when a return (flag 1) ' +
      'asked for more than the Main Store held; the rest is taken when the batch comes back. ' +
      'Refused, and listed on ERP GRN errors: { transaction_number: null, message: "Request ' +
      'failed", success: false, errors: [...] }.',
  })
  async receive(
    @Body(new ParseArrayPipe({ forbidNonWhitelisted: true, items: ErpGrnRowDto, whitelist: true }))
    rows: ErpGrnRowDto[],
    @Req() request: RequestContextLike,
  ) {
    const { shortfalls, transactionNumber } = await this.erpGrns.receive(
      rows,
      getIpAddress(request),
    );

    return {
      message: 'Request Sent Successfully!!',
      // Returns the Main Store could not cover in full: what went back and what is still owed.
      ...(shortfalls.length > 0 ? { shortfalls } : {}),
      success: true,
      transaction_number: transactionNumber,
    };
  }

  @Get('grns')
  @ApiOperation({ summary: 'GRNs with what was accepted and rejected, e.g. verified since a time' })
  async list(@Query() query: ListGrnEntriesQueryDto) {
    return { data: await this.erpGrns.list(query), message: 'Success', success: true };
  }

  @Get('stock')
  @ApiOperation({
    summary:
      'Before a return: how much of a batch the Main Store holds (main_store_qty), and which ' +
      'restaurants and counters hold the rest (held_elsewhere)',
  })
  async stock(@Query() query: ErpStockQueryDto) {
    return { data: await this.erpGrns.stock(query), message: 'Success', success: true };
  }

  @Get('grns/:grnNumber')
  @ApiOperation({ summary: 'One GRN: sent, accepted and rejected quantity of every batch' })
  @ApiParam({
    description: 'The grn_No, or the transaction_number AAHAR returned',
    name: 'grnNumber',
  })
  async get(@Param('grnNumber') grnNumber: string) {
    return { data: await this.erpGrns.get(grnNumber), message: 'Success', success: true };
  }
}

/** For the portal: the store team sees each ERP GRN and handles reverses still waiting. */
@ApiBearerAuth('access-token')
@ApiTags('grn-entries')
@Controller('grn-entries')
export class GrnEntriesController {
  constructor(private readonly erpGrns: ErpGrnsService) {}

  @Get()
  @Permissions('GRN_VIEW')
  @ApiOperation({ summary: 'GRNs sent by the ERP' })
  async list(@Query() query: ListGrnEntriesQueryDto) {
    return { data: await this.erpGrns.list(query), message: 'Success', success: true };
  }

  // Before :grnNumber, which would otherwise take "settings" as a GRN number.
  @Get('settings')
  @Permissions('GRN_VIEW')
  @ApiOperation({ summary: 'Which of the optional ERP GRN fields the ERP must send after all' })
  async settings() {
    return {
      data: { requiredFields: await this.erpGrns.requiredFields() },
      message: 'Success',
      success: true,
    };
  }

  @Put('settings')
  @Roles('Super Admin')
  @ApiOperation({ summary: 'Choose which optional ERP GRN fields are required (Super Admin)' })
  async saveSettings(
    @Body() body: ErpGrnSettingsDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.erpGrns.saveRequiredFields(body.requiredFields, actor(user, request)),
      message: 'Success',
      success: true,
    };
  }

  @Post('refusals/:id/receive')
  @HttpCode(200)
  @Permissions('GRN_POST')
  @ApiOperation({
    summary: 'Receive a refused GRN the store team fixed: the same checks as the ERP call',
  })
  @ApiBody({ type: [ErpGrnRowDto] })
  async receiveRefusal(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ParseArrayPipe({ forbidNonWhitelisted: true, items: ErpGrnRowDto, whitelist: true }))
    rows: ErpGrnRowDto[],
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.erpGrns.receiveRefusal(id, rows, actor(user, request)),
      message: 'Success',
      success: true,
    };
  }

  // Before :grnNumber, which would otherwise take "item-codes" as a GRN number.
  @Get('item-codes')
  @Permissions('GRN_VIEW')
  @ApiOperation({ summary: 'Each EAM item code and the AAHAR item it is mapped to' })
  async listItemCodes(@Query() query: PaginationQueryDto) {
    return { data: await this.erpGrns.listItemCodes(query), message: 'Success', success: true };
  }

  // Before :grnNumber, which would otherwise take "refusals" as a GRN number.
  @Get('refusals')
  @Permissions('GRN_VIEW')
  @ApiOperation({ summary: 'GRNs the ERP sent that AAHAR refused, with why (ERP GRN errors)' })
  async listRefusals(@Query() query: ListGrnRefusalsQueryDto) {
    return { data: await this.erpGrns.listRefusals(query), message: 'Success', success: true };
  }

  @Get(':grnNumber')
  @Permissions('GRN_VIEW')
  @ApiOperation({ summary: 'One GRN sent by the ERP' })
  @ApiParam({ name: 'grnNumber' })
  async get(@Param('grnNumber') grnNumber: string) {
    return { data: await this.erpGrns.get(grnNumber), message: 'Success', success: true };
  }

  @Post(':grnNumber/scan')
  @HttpCode(200)
  @Permissions('GRN_POST')
  @ApiOperation({
    summary: 'The storeman scans a pack of the goods-in: ticks its batch off, so it can leave',
  })
  @ApiParam({ name: 'grnNumber' })
  async scan(
    @Param('grnNumber') grnNumber: string,
    @Body() body: ScanGrnBatchDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.erpGrns.scanBatch(grnNumber, body.code, body.itemId, actor(user, request)),
      message: 'Success',
      success: true,
    };
  }

  @Post(':grnNumber/run')
  @HttpCode(200)
  @Permissions('GRN_POST')
  @ApiOperation({ summary: 'Run a waiting reverse now: take what the store holds of its batch' })
  @ApiParam({ name: 'grnNumber' })
  async run(
    @Param('grnNumber') grnNumber: string,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.erpGrns.run(grnNumber, actor(user, request)),
      message: 'Success',
      success: true,
    };
  }

  @Patch(':grnNumber/rerun')
  @Permissions('GRN_POST')
  @ApiOperation({ summary: 'Pause or resume a waiting reverse running again by itself' })
  @ApiParam({ name: 'grnNumber' })
  async setRerun(
    @Param('grnNumber') grnNumber: string,
    @Body() body: SetGrnEntryRerunDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.erpGrns.setRerun(grnNumber, body.active, actor(user, request)),
      message: 'Success',
      success: true,
    };
  }

  @Patch(':grnNumber/rows/:rowId')
  @Permissions('GRN_POST')
  @ApiOperation({ summary: 'Fill in what the ERP left blank on a received row' })
  @ApiParam({ name: 'grnNumber' })
  async fillRow(
    @Param('grnNumber') grnNumber: string,
    @Param('rowId', new ParseUUIDPipe()) rowId: string,
    @Body() body: FillGrnRowDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.erpGrns.fillRow(grnNumber, rowId, body, actor(user, request)),
      message: 'Success',
      success: true,
    };
  }

  @Patch(':grnNumber/close')
  @Permissions('GRN_POST')
  @ApiOperation({ summary: 'Close a waiting reverse that cannot finish, with a reason' })
  @ApiParam({ name: 'grnNumber' })
  async close(
    @Param('grnNumber') grnNumber: string,
    @Body() body: CloseGrnEntryDto,
    @CurrentUser() user: JwtRequestUser | undefined,
    @Req() request: RequestContextLike,
  ) {
    return {
      data: await this.erpGrns.close(grnNumber, body.reason, body.note, actor(user, request)),
      message: 'Success',
      success: true,
    };
  }
}

const actor = (user: JwtRequestUser | undefined, request: RequestContextLike) => ({
  actorId: getActorId(user),
  ipAddress: getIpAddress(request),
});
