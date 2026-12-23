Feature: Keeping the whiskey inventory
  Staff record every whiskey in one place and keep its details current.
  Anyone can look a whiskey up or read the whole inventory.

  @operation:create_whiskey_v0
  Scenario: Adding a whiskey to the inventory
    When staff add this whiskey:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    Then the whiskey is added
    And the whiskey is recorded as:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    And the response says where to fetch the new whiskey

  @operation:create_whiskey_v0
  Scenario: A whiskey need not have an age statement
    When staff add this whiskey:
      | name             | distillery | country  | type        | age  | abv  |
      | Ardbeg Uigeadail | Ardbeg     | Scotland | single malt | none | 54.2 |
    Then the whiskey is added
    And the whiskey is recorded as:
      | name             | distillery | country  | type        | age  | abv  |
      | Ardbeg Uigeadail | Ardbeg     | Scotland | single malt | none | 54.2 |

  @operation:create_whiskey_v0 @operation:get_whiskey_v0
  Scenario: A whiskey that was added can be fetched
    Given the inventory has these whiskeys:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    When staff fetch "Lagavulin 16"
    Then the whiskey is returned
    And the whiskey is recorded as:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |

  @operation:list_whiskeys_v0
  Scenario: An empty inventory lists no whiskeys
    When staff list the whiskeys
    Then the list is empty

  @operation:list_whiskeys_v0
  Scenario: Listing the inventory in name order
    Given the inventory has these whiskeys:
      | name             | distillery    | country  | type             | age  | abv  |
      | Redbreast 12     | Midleton      | Ireland  | single pot still | 12   | 40   |
      | Ardbeg Uigeadail | Ardbeg        | Scotland | single malt      | none | 54.2 |
      | Lagavulin 16     | Lagavulin     | Scotland | single malt      | 16   | 43   |
      | buffalo trace    | Buffalo Trace | USA      | bourbon          | none | 45   |
    When staff list the whiskeys
    Then the list is, in order:
      | Ardbeg Uigeadail |
      | buffalo trace    |
      | Lagavulin 16     |
      | Redbreast 12     |

  @operation:update_whiskey_v0
  Scenario: Changing one detail leaves the rest alone
    Given the inventory has these whiskeys:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    When staff change "Lagavulin 16" to:
      | abv  |
      | 43.5 |
    Then the whiskey is returned
    And the whiskey is recorded as:
      | name         | distillery | country  | type        | age | abv  |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43.5 |

  @operation:update_whiskey_v0
  Scenario: Changing every detail at once
    Given the inventory has these whiskeys:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    When staff change "Lagavulin 16" to:
      | name        | distillery           | country        | type         | age | abv |
      | Lagavulin 8 | Lagavulin Distillery | United Kingdom | blended malt | 8   | 48  |
    Then the whiskey is returned
    And the whiskey is recorded as:
      | name        | distillery           | country        | type         | age | abv |
      | Lagavulin 8 | Lagavulin Distillery | United Kingdom | blended malt | 8   | 48  |

  @operation:update_whiskey_v0
  Scenario: An age statement can be taken off
    Given the inventory has these whiskeys:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    When staff change "Lagavulin 16" to:
      | age  |
      | none |
    Then the whiskey is returned
    And the whiskey is recorded as:
      | name         | distillery | country  | type        | age  | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | none | 43  |

  @operation:update_whiskey_v0 @operation:get_whiskey_v0
  Scenario: A change is there the next time the whiskey is fetched
    Given the inventory has these whiskeys:
      | name         | distillery | country  | type        | age | abv |
      | Lagavulin 16 | Lagavulin  | Scotland | single malt | 16  | 43  |
    And staff have changed "Lagavulin 16" to:
      | name                  |
      | Lagavulin 16 Year Old |
    When staff fetch "Lagavulin 16 Year Old"
    Then the whiskey is returned
    And the whiskey is recorded as:
      | name                  | distillery | country  | type        | age | abv |
      | Lagavulin 16 Year Old | Lagavulin  | Scotland | single malt | 16  | 43  |
