import type { MenuArrangement, MenuArrangementInput, Restaurant } from '@aahar/api-client';
import { ApiClientError } from '@aahar/api-client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '@/lib/api';
import type * as LocationModule from '@/components/location-context';
import { page, renderScreen, reply } from '@/test/harness';
import { signedIn } from '@/test/auth';
import { atLocation, ppg } from '@/test/location';
import { MenuOrderPageClient } from './menu-order-page';

vi.mock('next/navigation', () => import('@/test/next-navigation'));
vi.mock('@/components/auth-provider', () => import('@/test/auth'));
vi.mock('@/components/location-context', async () => {
  const { getLocationTitle } = await vi.importActual<typeof LocationModule>(
    '@/components/location-context',
  );
  return { ...(await import('@/test/location')), getLocationTitle };
});
type OrganizationApi = typeof ApiModule.organizationApi;
const organizationApi = vi.hoisted(() => ({
  arrangeMenu: vi.fn<OrganizationApi['arrangeMenu']>(),
  getMenuArrangement: vi.fn<OrganizationApi['getMenuArrangement']>(),
  listRestaurants: vi.fn<OrganizationApi['listRestaurants']>(),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  organizationApi,
}));

const cafe = { hospital: ppg, hospitalId: ppg.id, id: 'r-cafe', restaurantName: 'Cafe Max' };
const deli = { hospital: ppg, hospitalId: ppg.id, id: 'r-deli', restaurantName: 'Deli' };
const item = (id: string, itemName: string, isActive = true) => ({
  id,
  isActive,
  isAvailable: true,
  itemName,
});
const cafeMenu: MenuArrangement = {
  categories: [
    { categoryId: 'c-breakfast', categoryName: 'Breakfast', items: [item('m-idli', 'Idli')] },
    {
      categoryId: 'c-lunch',
      categoryName: 'Lunch',
      items: [item('m-thali', 'Thali'), item('m-rice', 'Curd rice', false)],
    },
  ],
  restaurantId: cafe.id,
};
/** What a save sends, answered as the server does: the order it now has. */
const saves = () => organizationApi.arrangeMenu.mock.calls.map(([body]) => body);
const categoryNames = () =>
  within(screen.getByRole('list', { name: 'Category order' }))
    .getAllByRole('button', { expanded: false })
    .map((button) => button.textContent);

function answerSaves() {
  organizationApi.arrangeMenu.mockImplementation((body: MenuArrangementInput) =>
    reply({
      categories: body.categoryIds.map((categoryId) => {
        const category = cafeMenu.categories.find((entry) => entry.categoryId === categoryId)!;
        return {
          ...category,
          items: body.menuIds.flatMap((id) => category.items.filter((entry) => entry.id === id)),
        };
      }),
      restaurantId: body.restaurantId,
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  atLocation(ppg);
  signedIn(['RESTAURANT_MENU_VIEW', 'RESTAURANT_MENU_UPDATE']);
  organizationApi.listRestaurants.mockReturnValue(page([cafe, deli] as Restaurant[]));
  organizationApi.getMenuArrangement.mockImplementation((restaurantId) =>
    reply(restaurantId === cafe.id ? cafeMenu : { categories: [], restaurantId: restaurantId }),
  );
  answerSaves();
});

describe('Menu order', () => {
  it("shows the first restaurant's categories, each with its count, in the guests' order", async () => {
    renderScreen(<MenuOrderPageClient />);

    expect(
      await screen.findByRole('button', { expanded: false, name: /Breakfast/ }),
    ).toHaveAttribute('aria-expanded', 'false');
    expect(categoryNames()).toEqual(['1BBreakfast1 item', '2LLunch2 items']);
    expect(screen.getByRole('combobox', { name: 'Restaurant' })).toHaveValue(cafe.id);
    // The top one cannot go up, the last cannot go down.
    expect(screen.getByRole('button', { name: 'Move Breakfast up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Lunch down' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Breakfast to the top' })).toBeDisabled();
  });

  it('saves the whole order on each move, categories and items alike', async () => {
    const { user } = renderScreen(<MenuOrderPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Move Lunch up' }));
    expect(categoryNames()).toEqual(['1LLunch2 items', '2BBreakfast1 item']);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
    expect(saves()).toEqual([
      {
        categoryIds: ['c-lunch', 'c-breakfast'],
        menuIds: ['m-thali', 'm-rice', 'm-idli'],
        restaurantId: cafe.id,
      },
    ]);

    await user.click(screen.getByRole('button', { name: /Lunch/, expanded: false }));
    const lunch = screen.getByRole('list', { name: 'Lunch items' });
    expect(within(lunch).getByText('Inactive')).toBeInTheDocument();
    await user.click(within(lunch).getByRole('button', { name: 'Move Curd rice up' }));
    expect(
      within(lunch)
        .getAllByRole('listitem')
        .map((row) => row.textContent),
    ).toEqual(['1CRCurd riceInactive', '2TThali']);
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1]!.menuIds).toEqual(['m-rice', 'm-thali', 'm-idli']);
  });

  it('moves a category to the top in one click', async () => {
    const { user } = renderScreen(<MenuOrderPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Move Lunch to the top' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.categoryIds).toEqual(['c-lunch', 'c-breakfast']);
  });

  it('drags a category into place, saved once when it is dropped', async () => {
    renderScreen(<MenuOrderPageClient />);
    const row = async (name: RegExp) =>
      (await screen.findByRole('button', { expanded: false, name })).closest('[draggable="true"]')!;
    const lunch = await row(/Lunch/);
    const breakfast = await row(/Breakfast/);

    fireEvent.dragStart(lunch, { dataTransfer: { effectAllowed: '' } });
    fireEvent.dragOver(breakfast);
    expect(categoryNames()).toEqual(['1LLunch2 items', '2BBreakfast1 item']);
    expect(saves()).toHaveLength(0);
    fireEvent.dragEnd(lunch);

    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.categoryIds).toEqual(['c-lunch', 'c-breakfast']);
  });

  it('drags an item within its category, leaving the categories as they are', async () => {
    const { user } = renderScreen(<MenuOrderPageClient />);

    await user.click(await screen.findByRole('button', { expanded: false, name: /Lunch/ }));
    const lunch = screen.getByRole('list', { name: 'Lunch items' });
    const rice = within(lunch).getByText('Curd rice').closest('[draggable="true"]')!;
    const thali = within(lunch).getByText('Thali').closest('[draggable="true"]')!;

    fireEvent.dragStart(rice, { dataTransfer: { effectAllowed: '' } });
    fireEvent.dragOver(thali);
    fireEvent.dragEnd(rice);

    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toEqual({
      categoryIds: ['c-breakfast', 'c-lunch'],
      menuIds: ['m-idli', 'm-rice', 'm-thali'],
      restaurantId: cafe.id,
    });
  });

  it('a save the server refuses says so and puts back the saved order', async () => {
    organizationApi.arrangeMenu.mockRejectedValue(new ApiClientError(404, 'Restaurant not found'));
    const { user } = renderScreen(<MenuOrderPageClient />);

    await user.click(await screen.findByRole('button', { name: 'Move Lunch up' }));
    expect(await screen.findByText('Menu order was not saved')).toBeInTheDocument();
    await waitFor(() => expect(categoryNames()).toEqual(['1BBreakfast1 item', '2LLunch2 items']));
  });

  it('another restaurant shows its own menu; viewers see the order without arrows', async () => {
    signedIn(['RESTAURANT_MENU_VIEW']);
    const { user } = renderScreen(<MenuOrderPageClient />);

    await screen.findByRole('button', { expanded: false, name: /Breakfast/ });
    expect(screen.queryByRole('button', { name: /^Move/ })).not.toBeInTheDocument();
    expect(document.querySelector('[draggable="true"]')).toBeNull();
    expect(screen.getByText('Open a category to see its items in order.')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Restaurant' }), deli.id);
    expect(await screen.findByText(/Nothing is on this restaurant's menu yet/)).toBeInTheDocument();
    expect(organizationApi.getMenuArrangement).toHaveBeenLastCalledWith(deli.id);
  });
});
