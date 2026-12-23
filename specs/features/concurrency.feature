Feature: The inventory stays consistent when changes arrive together
  More than one member of staff can record whiskeys at the same time.
  However their requests overlap, names stay unique.

  @operation:create_whiskey_v0
  Scenario: The same whiskey added twice at once is added only once
    When staff add this whiskey twice at once:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    Then one request succeeds and the other is refused because the name is taken
    And the inventory holds 1 whiskey

  @operation:update_whiskey_v0
  Scenario: Two whiskeys renamed to the same name at once do not both take it
    Given the inventory has these whiskeys:
      | name             | distillery | country  | type        | age  | abv  |
      | Lagavulin 16     | Lagavulin  | Scotland | single malt | 16   | 43   |
      | Ardbeg Uigeadail | Ardbeg     | Scotland | single malt | none | 54.2 |
    When staff rename "Lagavulin 16" and "Ardbeg Uigeadail" to "Islay Special" at once
    Then one request succeeds and the other is refused because the name is taken
    And the inventory holds 2 whiskeys
