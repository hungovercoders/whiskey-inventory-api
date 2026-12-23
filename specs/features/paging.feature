Feature: Listing the inventory a page at a time
  An inventory can be long, so it is listed in pages. Each page says whether
  there are more whiskeys to list, and the pages together are the whole
  inventory in name order, ignoring case.

  Background:
    Given the inventory has these whiskeys:
      | name             | distillery    | country  | type             | age  | abv  |
      | Redbreast 12     | Midleton      | Ireland  | single pot still | 12   | 40   |
      | Ardbeg Uigeadail | Ardbeg        | Scotland | single malt      | none | 54.2 |
      | Lagavulin 16     | Lagavulin     | Scotland | single malt      | 16   | 43   |
      | buffalo trace    | Buffalo Trace | USA      | bourbon          | none | 45   |
      | Nikka Coffey     | Nikka         | Japan    | single grain     | none | 45   |

  @operation:list_whiskeys_v0
  Scenario: Reading the inventory two whiskeys at a time
    When staff list the whiskeys 2 at a time
    Then the list is, in order:
      | Ardbeg Uigeadail |
      | buffalo trace    |
    And there are more whiskeys to list
    When staff list the next page
    Then the list is, in order:
      | Lagavulin 16 |
      | Nikka Coffey |
    And there are more whiskeys to list
    When staff list the next page
    Then the list is, in order:
      | Redbreast 12 |
    And there are no more whiskeys to list

  @operation:list_whiskeys_v0
  Scenario: A page that ends with the last whiskey is the last page
    When staff list the whiskeys 5 at a time
    Then the list holds 5 whiskeys
    And there are no more whiskeys to list

  @operation:list_whiskeys_v0
  Scenario: A page holds 20 whiskeys unless asked otherwise
    Given the inventory has 20 more whiskeys
    When staff list the whiskeys
    Then the list holds 20 whiskeys
    And there are more whiskeys to list

  @operation:list_whiskeys_v0
  Scenario Outline: A page holds between 1 and 100 whiskeys
    When staff list the whiskeys <size> at a time
    Then the request is refused as invalid, pointing at "limit"

    Examples:
      | size |
      | 0    |
      | 101  |

  @operation:list_whiskeys_v0
  Scenario: A page marker the inventory did not issue is refused
    When staff list the whiskeys from the page marker "made-up"
    Then the page marker is refused
