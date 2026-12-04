import { BadRequestException } from '@nestjs/common';
export function pagination(limit = '100', offset = '0') {
  if (
    !/^\d+$/.test(limit) ||
    !/^\d+$/.test(offset) ||
    +limit < 1 ||
    +limit > 500 ||
    !Number.isSafeInteger(+offset)
  )
    throw new BadRequestException(
      'Expected a limit of 1–500 and a nonnegative offset',
    );
  return { limit: +limit, offset: +offset };
}
