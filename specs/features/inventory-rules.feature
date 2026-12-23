Feature: Rules the inventory enforces
  Whiskey names are unique, the details must make sense, and a whiskey that
  is not in the inventory cannot be fetched or changed.

  Background:
    Given the inventory has these whiskeys:
      | name             | distillery | country  | type        | age  | abv  |
      | Lagavulin 16     | Lagavulin  | Scotland | single malt | 16   | 43   |
      | Ardbeg Uigeadail | Ardbeg     | Scotland | single malt | none | 54.2 |

  @operation:create_whiskey_v0
  Scenario: Two whiskeys cannot share a name
    When staff add this whiskey:
      | name         | distillery | country | type    | age | abv |
      | Lagavulin 16 | Elsewhere  | Ireland | blended | 16  | 40  |
    Then the request is refused because the name is taken
    And the inventory holds 2 whiskeys

  @operation:create_whiskey_v0
  Scenario: Names are compared ignoring case and surrounding spaces
    When staff add another whiskey named "  lagavulin 16 "
    Then the request is refused because the name is taken
    And the inventory holds 2 whiskeys

  @operation:update_whiskey_v0
  Scenario: A whiskey cannot be renamed to another whiskey's name
    When staff change "Ardbeg Uigeadail" to:
      | name         |
      | LAGAVULIN 16 |
    Then the request is refused because the name is taken
    And "Ardbeg Uigeadail" is still in the inventory, unchanged

  @operation:update_whiskey_v0
  Scenario: A whiskey can be renamed to a different spelling of its own name
    When staff change "Lagavulin 16" to:
      | name         |
      | LAGAVULIN 16 |
    Then the whiskey is returned
    And the whiskey is recorded as:
      | name         | distillery | country  | type        | age | abv |
      | LAGAVULIN 16 | Lagavulin  | Scotland | single malt | 16  | 43  |

  @operation:create_whiskey_v0
  Scenario Outline: A whiskey needs sensible details
    When staff try to add a whiskey with <problem>
    Then the request is refused as invalid, pointing at "<field>"
    And the inventory holds 2 whiskeys

    Examples:
      | problem                        | field      |
      | no name                        | name       |
      | a blank name                   | name       |
      | a name of 101 characters       | name       |
      | no distillery                  | distillery |
      | a blank distillery             | distillery |
      | a distillery of 101 characters | distillery |
      | no country                     | country    |
      | a blank country                | country    |
      | a country of 61 characters     | country    |
      | no type                        | type       |
      | an unknown type                | type       |
      | an age of 0 years              | age        |
      | an age of 101 years            | age        |
      | an age of 12.5 years           | age        |
      | no abv                         | abv        |
      | a negative abv                 | abv        |
      | an abv above 100               | abv        |
      | an unexpected detail           |            |

  @operation:update_whiskey_v0
  Scenario Outline: A changed detail must be sensible too
    When staff try to change "Lagavulin 16" to have <problem>
    Then the request is refused as invalid, pointing at "<field>"
    And "Lagavulin 16" is still in the inventory, unchanged

    Examples:
      | problem                  | field      |
      | a blank name             | name       |
      | a name of 101 characters | name       |
      | a blank distillery       | distillery |
      | a blank country          | country    |
      | an unknown type          | type       |
      | an age of 0 years        | age        |
      | an abv above 100         | abv        |
      | an unexpected detail     |            |

  @operation:update_whiskey_v0
  Scenario: A change must change something
    When staff send no changes for "Lagavulin 16"
    Then the request is refused as invalid
    And "Lagavulin 16" is still in the inventory, unchanged

  @operation:get_whiskey_v0 @operation:update_whiskey_v0
  Scenario Outline: A whiskey that is not in the inventory cannot be used
    When staff <action> a whiskey that is not in the inventory
    Then the whiskey is not found

    Examples:
      | action |
      | fetch  |
      | change |

  @operation:get_whiskey_v0 @operation:update_whiskey_v0
  Scenario Outline: A whiskey is identified by a UUID
    When staff <action> the whiskey with id "not-a-uuid"
    Then the request is refused as invalid, pointing at "whiskey_id"

    Examples:
      | action |
      | fetch  |
      | change |
