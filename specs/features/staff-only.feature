Feature: Only staff change the inventory
  Anyone can read the inventory. Adding a whiskey and changing one is for
  signed-in staff.

  @operation:create_whiskey_v0
  Scenario: Adding a whiskey needs a signed-in member of staff
    When someone who is not signed in tries to add this whiskey:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    Then they are asked to sign in
    And the inventory holds 0 whiskeys

  @operation:update_whiskey_v0
  Scenario: Changing a whiskey needs a signed-in member of staff
    Given the inventory has these whiskeys:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    When someone who is not signed in tries to change "Lagavulin 16" to:
      | abv |
      | 46  |
    Then they are asked to sign in
    And "Lagavulin 16" is still in the inventory, unchanged

  @operation:list_whiskeys_v0 @operation:get_whiskey_v0
  Scenario: Reading the inventory needs no sign-in
    Given the inventory has these whiskeys:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    When someone who is not signed in lists the whiskeys and fetches "Lagavulin 16"
    Then every one of those requests succeeds
